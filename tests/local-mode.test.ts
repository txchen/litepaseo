import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { requestTicket } from "./local-ticket-socket.ts";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Auth } from "../src/server/auth.ts";
import { createApp } from "../src/server/app.ts";
import { Hosts } from "../src/server/hosts.ts";
import { seedLocalHost } from "../src/server/worker.ts";
import { Store } from "../src/server/store.ts";
import { isolatedCliEnv, findFreePort } from "./test-env.ts";

function fixture(t: test.TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "lp-local-"));
  const store = new Store(dir);
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  return { store, dir };
}

test("seeding is opt-in, strict and never replaces configured hosts", t => {
  const { store } = fixture(t), endpoint = "127.0.0.1:1234";
  for (const value of [undefined, ""]) seedLocalHost(store, value);
  for (const value of ["localhost:4", "http://" + endpoint, "/home/paseo", endpoint + "/", "pw@" + endpoint, "127.0.0.1:0", "127.0.0.1:65536"]) assert.throws(() => seedLocalHost(store, value), /LITEPASEO_AUTO_LOCAL_HOST/);
  assert.deepEqual(store.hosts(), []);
  for (const port of [1, 65535]) {
    const target = "127.0.0.1:" + port;
    seedLocalHost(store, target);
    const [seed] = store.hosts(); assert.equal(seed.connection, target); store.removeHost(seed.id);
  }
  const configured = store.addHost("Remote", "remote:1234");
  const hosts = () => store.hosts().map(host => ({ ...host }));
  seedLocalHost(store, endpoint); assert.deepEqual(hosts(), [configured]); store.removeHost(configured.id);
  seedLocalHost(store, endpoint);
  const [local] = hosts(); assert.deepEqual(local, { id: local.id, label: "Local", connection: endpoint });
  store.db.prepare("UPDATE hosts SET label='Renamed'").run();
  seedLocalHost(store, endpoint); assert.deepEqual(hosts(), [{ ...local, label: "Renamed" }]);
  store.removeHost(local.id); seedLocalHost(store, endpoint); assert.notEqual(store.hosts()[0].id, local.id);
});

test("ticket capacity, expiry and generation boundaries", t => {
  const { store } = fixture(t); let token = "first";
  const auth = new Auth(store, () => token);
  const mint = () => auth.issueTicket(0).ticket!;
  const use = (ticket: string, now = 1) => auth.exchangeTicket(ticket, "client", "test", () => now).ok;
  const first = mint(); for (let i = 1; i < 16; i++) mint();
  assert.equal(auth.issueTicket(1).error, "busy"); assert.equal(use(first, 30000), false);
  const changed = mint(); token = "second"; assert.equal(use(changed), false);
  const revoked = mint(); store.revokeSessions(); assert.equal(use(revoked), false);
  assert.equal(new Auth(store, token).exchangeTicket(mint(), "client", "test", () => 1).ok, false);
  const before = mint(); store.setSetting("totp_secret", "ABC");
  assert.equal(auth.issueTicket().error, "totp_required"); assert.equal(use(before), false);
  store.setSetting("totp_secret", null); assert.equal(use(before), false);
  assert.equal(use(mint()), true);
});

test("ticket expiry uses consume time after acquiring the SQLite write lock", t => {
  const { store } = fixture(t), auth = new Auth(store, "test");
  const ticket = auth.issueTicket(0).ticket!;
  // Model a lock wait that spans expiry without sleeping for 30 seconds.
  const clock = () => store.db.isTransaction ? 30_001 : 29_999;
  assert.equal(auth.exchangeTicket(ticket, "client", "test", clock).ok, false);
  assert.deepEqual(store.sessions(), []);
});

test("exchange requires a real loopback peer and the bound Host", async t => {
  const { dir, store } = fixture(t), origin = "http://127.0.0.1:4567";
  const app = createApp(store, new Hosts(), "test", dir, { localOrigin: () => origin });
  try {
    const request = (host: string, remoteAddress?: string) => app.request("/api/local-login", {
      method: "POST", headers: { host, origin, "X-LitePaseo": "1", "content-type": "application/json" },
      body: JSON.stringify({ ticket: app.issueTicket().ticket }),
    }, { incoming: { socket: { remoteAddress } } });
    assert.equal((await request("127.0.0.1:4567")).status, 403);
    assert.equal((await request("localhost:4567", "127.0.0.1")).status, 403);
    assert.equal((await request("127.0.0.1:4567", "127.0.0.2")).status, 403);
    assert.equal((await request("127.0.0.1:4567", "::ffff:127.0.0.1")).status, 204);
    store.setSetting("totp_secret", "ABC");
    assert.equal((await request("127.0.0.1:4567", "127.0.0.1")).status, 403);
  } finally { app.dispose(); }
});

test("exchange rejects malformed and cross-origin requests without cache or CORS grants", async t => {
  const { dir, store } = fixture(t), origin = "http://127.0.0.1:4567";
  const app = createApp(store, new Hosts(), "test", dir, { localOrigin: () => origin });
  try {
    const headers = new Headers({ host: new URL(origin).host, origin, "X-LitePaseo": "1", "content-type": "application/json" });
    const body = JSON.stringify({ ticket: app.issueTicket().ticket });
    const check = async (h: Headers, b: string, status: number) => {
      const res = await app.request("/api/local-login", { method: "POST", headers: h, body: b }, { incoming: { socket: { remoteAddress: "127.0.0.1" } } });
      assert.equal(res.status, status);
      assert.equal(res.headers.get("cache-control"), "no-store");
      assert.equal(res.headers.get("access-control-allow-origin"), null);
      assert.equal(res.headers.get("set-cookie"), null);
      return res;
    };
    for (const name of ["origin", "X-LitePaseo"]) {
      const missing = new Headers(headers); missing.delete(name); await check(missing, body, 403);
    }
    const text = new Headers(headers); text.set("content-type", "text/plain"); await check(text, body, 400);
    await check(headers, "{", 400);
    const unknown = JSON.stringify({ ticket: "A".repeat(43) });
    for (let i = 0; i < 10; i++) await check(headers, unknown, 401);
    const limited = await check(headers, body, 429);
    assert.ok(Number(limited.headers.get("retry-after")) > 0);
  } finally { app.dispose(); }
});

test("private socket mints a one-use browser session only in direct loopback context", async t => {
  const { store, dir } = fixture(t), path = join(dir, "control.sock");
  const env = isolatedCliEnv(dir, { port: await findFreePort() });
  const cli = (...args: string[]) => execFileSync(process.execPath, ["dist/server/cli.mjs", ...args], { env, encoding: "utf8", timeout: 15000 });
  const mint = () => requestTicket(path);
  for (const [flag, bind] of [["", "127.0.0.1"], ["1", "0.0.0.0"], ["1", "127.0.0.1"]]) {
    env.LITEPASEO_LOCAL_LOGIN = flag; env.LITEPASEO_BIND = bind;
    const enabled = flag === "1" && bind === "127.0.0.1";
    const { workerPid } = JSON.parse(cli("start", "--json"));
    const url = "http://127.0.0.1:" + env.LITEPASEO_PORT;
    try {
      const minted = await mint();
      const exchange = (extra = {}, body = JSON.stringify({ ticket: minted.ticket })) => fetch(url + "/api/local-login", { method: "POST", headers: { origin: url, "X-LitePaseo": "1", "content-type": "application/json", ...extra }, body });
      if (!enabled) { assert.equal(minted.error, "disabled"); assert.equal((await exchange()).status, 404); continue; }
      assert.equal(statSync(dir).mode & 0o777, 0o700); assert.equal(statSync(path).mode & 0o777, 0o600);
      assert.equal(minted.expiresIn, 30); assert.match(minted.ticket!, /^[\w-]{43}$/);
      for (const name of ["Forwarded", "X-Forwarded-Port", "X-Real-IP", "CF-Ray", "Origin", "X-LitePaseo"]) assert.equal((await exchange({ [name]: "other" })).status, 403, name);
      const pair = await Promise.all([exchange(), exchange()]); assert.deepEqual(pair.map(r => r.status).sort(), [204, 401]);
      const success = pair.find(r => r.ok)!; assert.equal(success.headers.get("cache-control"), "no-store");
      const setCookie = success.headers.get("set-cookie")!;
      for (const attr of [/; HttpOnly/i, /; Path=\/(;|$)/i, /; SameSite=Strict/i, /; Max-Age=2592000/i]) assert.match(setCookie, attr);
      assert.doesNotMatch(setCookie, /; Secure/i);
      const cookie = setCookie.split(";")[0]; assert.match(cookie, /^lp_session=/);
      assert.equal((await fetch(url + "/api/health", { headers: { cookie } })).status, 200);
      assert.equal((await fetch(url + "/api/logout", { method: "POST", headers: { cookie } })).status, 403);
      minted.ticket = (await mint()).ticket;
      const previous = store.sessions().map(s => s.id);
      for (const response of await Promise.all([exchange({ cookie }), exchange({ cookie })])) {
        assert.equal(response.status, 204); assert.equal(response.headers.get("set-cookie"), null);
        assert.equal(response.headers.get("cache-control"), "no-store");
      }
      assert.equal((await exchange()).status, 401, "authenticated discard prevents anonymous replay");
      const malformed = await exchange({ cookie }, "not JSON");
      assert.equal(malformed.status, 400);
      assert.equal(malformed.headers.get("set-cookie"), null);
      assert.deepEqual(store.sessions().map(s => s.id), previous);
      assert.equal((await fetch(url + "/api/health", { headers: { cookie } })).status, 200);
      minted.ticket = (await mint()).ticket; // A fresh, unspent ticket must not survive restart.

      // Freeze the real worker until the supervisor has timed out, then verify
      // the delayed IPC message doesn't cost even one slot on the fresh worker.
      process.kill(workerPid, "SIGKILL");
      let replacement: number | undefined;
      for (let i = 0; i < 50; i++) {
        const status = JSON.parse(cli("status", "--json"));
        if (status.ready && status.workerPid !== workerPid) { replacement = status.workerPid; break; }
        await new Promise(r => setTimeout(r, 100));
      }
      assert.ok(replacement); assert.equal((await exchange()).status, 401);
      process.kill(replacement, "SIGSTOP");
      try { assert.equal((await mint()).error, "not_ready"); } finally { process.kill(replacement, "SIGCONT"); }
      for (let i = 0; i < 16; i++) assert.ok((await mint()).ticket);
      assert.equal((await mint()).error, "busy");
    } finally { cli("stop"); }
  }
});
