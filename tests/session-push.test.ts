import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/server/store.ts";
import { Hosts } from "../src/server/hosts.ts";
import { createApp } from "../src/server/app.ts";

const agent = (extra: Record<string, unknown> = {}) => ({
  id: "a1",
  title: "Ship notifications",
  status: "running",
  provider: "codex",
  cwd: "/code/litepaseo",
  updatedAt: new Date().toISOString(),
  pendingPermissions: [],
  ...extra,
});

test("cookie sign-in, CSRF header, revocation, and a daemon update becoming a push", async () => {
  const directory = mkdtempSync(join(tmpdir(), "litepaseo-cookie-"));
  const store = new Store(directory);
  const hosts = new Hosts();
  const host = store.addHost("MacBook", "ws://example.invalid/ws");
  let observer: any;
  hosts.setLabel(host.id, host.label);
  hosts.attach(
    host.id,
    {
      getConnectionState: () => ({ status: "connected" }),
      subscribeConnectionStatus: () => () => {},
      getLastServerInfoMessage: () => ({ features: { directorySync: true } }),
      observeAgents: () => ({
        subscribe: (o: unknown) => {
          observer = o;
          return () => {};
        },
        release: async () => {},
      }),
      close: async () => {},
    } as never,
    { dispose: async () => {} } as never,
  );
  observer.snapshot({
    entries: [{ agent: agent(), project: { projectKey: "k", projectName: "litepaseo" }, syncSeq: 1 }],
    pageInfo: { hasMore: false, nextCursor: null },
    sync: { generation: "g", headSeq: 1, mode: "snapshot", removals: [] },
  });
  const pushes: { endpoint: string; payload: any }[] = [];
  const app = createApp(store, hosts, "test-token", directory, {
    pushSender: {
      async send(subscription, payload) {
        pushes.push({ endpoint: subscription.endpoint, payload: JSON.parse(payload) });
      },
    },
  });
  const call = (path: string, init: { method?: string; body?: unknown; cookie?: string; csrf?: boolean } = {}) =>
    app.request("/api" + path, {
      method: init.method ?? "GET",
      headers: {
        "Content-Type": "application/json",
        ...(init.cookie ? { cookie: init.cookie } : {}),
        ...(init.csrf ? { "x-litepaseo": "1" } : {}),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  try {
    assert.deepEqual(await (await call("/auth")).json(), { authenticated: false, totp: false });
    assert.equal((await call("/hosts")).status, 401);
    assert.equal((await call("/login", { method: "POST", body: { token: "wrong" } })).status, 401);
    const login = await call("/login", { method: "POST", body: { token: "test-token" } });
    assert.equal(login.status, 200);
    const setCookie = login.headers.get("set-cookie")!;
    assert.match(setCookie, /lp_session=[\w-]+;/);
    assert.match(setCookie, /HttpOnly/i);
    assert.match(setCookie, /SameSite=Strict/i);
    const cookie = setCookie.split(";")[0];
    assert.deepEqual(await (await call("/auth", { cookie })).json(), { authenticated: true, totp: false });
    const plain = await call("/hosts", { cookie });
    assert.equal(plain.status, 200);
    assert.equal(plain.headers.get("set-cookie"), null, "a fresh session is not reissued on every response");

    const savedSession = store.sessions()[0];
    store.touchSession(savedSession.id, Date.now() - 7200_000, savedSession.expires);
    const renewed = await call("/auth", { cookie });
    assert.match(renewed.headers.get("set-cookie")!, /Max-Age=259199[89]|Max-Age=2592000/);
    assert.ok(store.sessionById(savedSession.id)!.lastSeen > savedSession.lastSeen);
    store.touchSession(savedSession.id, Date.now() - 7200_000, store.sessionById(savedSession.id)!.expires);
    const relogin = await call("/login", { method: "POST", body: { token: "test-token" }, cookie });
    assert.equal(relogin.headers.getSetCookie().length, 1, "login sets exactly one session cookie, even when the old one is due for renewal");
    await call("/logout", { method: "POST", body: {}, cookie: relogin.headers.get("set-cookie")!.split(";")[0], csrf: true });

    // Writes with only a cookie must carry the same-origin header.
    const subscription = { endpoint: "https://push.example/device", keys: { p256dh: "p", auth: "a" } };
    const subscribe = { method: "POST", body: { subscription, prefs: { attention: true, turns: true } }, cookie };
    assert.equal((await call("/push/subscribe", subscribe)).status, 403);
    assert.equal((await call("/push/subscribe", { ...subscribe, csrf: true })).status, 200);
    for (const prefs of [{ attention: true, turns: true }, { attention: true, failures: true, turns: false }, { attention: true, failures: false, turns: true }]) {
      assert.equal((await call("/push/subscribe", { ...subscribe, body: { subscription, prefs }, csrf: true })).status, 200);
      const status = await (await call("/push/status", { method: "POST", cookie, csrf: true, body: { endpoint: subscription.endpoint } })).json();
      assert.deepEqual(status.prefs, { ...prefs, failures: prefs.failures ?? prefs.turns });
    }
    await call("/push/subscribe", { ...subscribe, csrf: true });
    assert.match((await (await call("/push/key", { cookie })).json()).publicKey, /^[\w-]{80,}$/);

    // A timeline subscription alone does not mean the conversation is visible.
    const otherLogin = await call("/login", { method: "POST", body: { token: "test-token" } });
    const otherCookie = otherLogin.headers.get("set-cookie")!.split(";")[0];
    const otherSubscribe = { ...subscribe, cookie: otherCookie, csrf: true,
      body: { subscription: { ...subscription, endpoint: "https://push.example/desktop" }, prefs: { attention: true, turns: true } } };
    await call("/push/subscribe", otherSubscribe);
    await call("/push/unsubscribe", { method: "POST", cookie: otherCookie, csrf: true, body: { endpoint: subscription.endpoint } });
    assert.ok(store.pushSubscriptions().some((s) => s.endpoint === subscription.endpoint), "another session cannot drop this device's pushes");
    const originalWatch = hosts.watchTimeline;
    hosts.watchTimeline = () => () => {};
    const desktopStream = await call(`/hosts/${host.id}/agents/a1/timeline/stream`, { cookie: otherCookie });
    hosts.watchTimeline = originalWatch;

    // The daemon reports a permission request: the subscribed device gets a push.
    observer.update({
      type: "agent_update",
      payload: {
        kind: "upsert",
        agent: agent({ pendingPermissions: [{ id: "p1", name: "Bash", title: "run the tests", kind: "tool" }] }),
        generation: "g",
        seq: 2,
      },
    });
    await new Promise((r) => setImmediate(r));
    assert.equal(pushes.length, 2);
    assert.equal(pushes[0].endpoint, subscription.endpoint);
    assert.equal(pushes[0].payload.title, "litepaseo · needs your input");
    assert.equal(pushes[0].payload.url, `/?session=${encodeURIComponent(host.id + ":a1")}`);
    assert.equal((await (await call("/health", { cookie })).json()).waiting, 1);

    await desktopStream.body!.cancel();
    pushes.length = 0;
    // A desktop without push enrollment can quiet every device.
    store.removePushSubscription("https://push.example/desktop");
    const presence = { method: "PUT", cookie: otherCookie,
      body: { tab: "82ef3b61-c044-4626-968d-f3ec6f386775", seq: 1, key: host.id + ":a1" } };
    assert.equal((await call("/presence", presence)).status, 403);
    assert.equal((await call("/presence", { ...presence, csrf: true })).status, 200);
    observer.update({
      type: "agent_update",
      payload: { kind: "upsert", agent: agent({ status: "idle" }), generation: "g", seq: 3 },
    });
    await new Promise(r => setImmediate(r));
    assert.equal(pushes.length, 0, "desktop presence suppresses the phone too");
    // Revoking the viewing browser must release its quiet lease immediately.
    await call("/logout", { method: "POST", cookie: otherCookie, csrf: true });

    // The next turn fails after signing out the viewer: the phone receives it.
    observer.update({
      type: "agent_update",
      payload: { kind: "upsert", agent: agent(), generation: "g", seq: 4 },
    });
    observer.update({
      type: "agent_update",
      payload: { kind: "upsert", agent: agent({ status: "error", lastError: "failed" }), generation: "g", seq: 5 },
    });
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(pushes.map((p) => p.payload.title), ["litepaseo · turn failed"]);
    assert.equal((await (await call("/health", { cookie })).json()).waiting, 0, "an unread finished turn is not waiting for input");

    // Devices and revocation: signing out the session removes its push subscription too.
    const devices = await (await call("/sessions", { cookie })).json();
    assert.equal(devices.length, 1);
    assert.equal(devices[0].current, true);
    assert.equal((await call("/logout", { method: "POST", body: {}, cookie, csrf: true })).status, 200);
    assert.equal((await call("/hosts", { cookie })).status, 401, "a signed-out cookie is dead");
    assert.deepEqual(store.pushSubscriptions(), [], "and so is its device's push subscription");

    // Bearer token access (CLI, scripts) still works and needs no CSRF header.
    const bearer = await app.request("/api/board", { headers: { authorization: "Bearer test-token" } });
    assert.equal(bearer.status, 200);
  } finally {
    await hosts.close();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
