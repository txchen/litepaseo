import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HostQueueWatcher, supportsHostMessageQueue } from "../src/server/host-queue.ts";
import { Hosts } from "../src/server/hosts.ts";
import { Store } from "../src/server/store.ts";
import { createApp } from "../src/server/app.ts";

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "lp-m3a-")), store = new Store(dir), hosts = new Hosts();
  let native = true, provider = "claude", connected = true, fail = false, syncStatus = "ready";
  let nullData = false;
  let reason: "already_dispatching" | "not_found" | undefined;
  const items: any[] = [];
  const calls: any[] = [];
  const listeners = new Set<() => void>();
  let subscriptions = 0, releases = 0, reads = 0;
  const driver = {
    getConnectionState: () => ({ status: connected ? "connected" : "disconnected" }),
    getLastServerInfoMessage: () => ({ features: { agentMessageQueue: native, nonAgentMessageQueue: native } }),
    agentQueue: () => ({
      getSnapshot: () => ({ status: syncStatus, data: nullData ? null : { items, meta: { held: true } } }),
      subscribe: (fn: () => void) => { subscriptions++; listeners.add(fn); return () => { releases++; listeners.delete(fn); }; },
    }),
    listAgentQueue: async () => { reads++; return { items, held: true }; },
    sendMessage: async (...args: any[]) => { calls.push(args); if (fail) throw Error("upstream secret"); },
    withdrawAgentQueueItem: async (_agent: string, id: string) => {
      if (fail) throw Error("upstream secret");
      return reason ? { withdrawn: false, reason } : { withdrawn: true, item: items.find(item => item.id === id) };
    },
    promoteAgentQueueItem: async (...args: any[]) => {
      calls.push(args);
      if (fail) throw Error("upstream secret");
      return reason ? { promoted: false, reason } : { promoted: true };
    },
    uploadFile: async () => ({ file: { id: "file", fileName: "note.txt", mimeType: "text/plain", size: 4, path: "/tmp/note" } }),
  };
  hosts.clients.set("h", { driver, directory: { facts: () => ({ provider, capabilities: { supportsImages: true, supportsToolInvocations: true } }) },
    api: { agents: { ref: () => ({ send: async (...args: any[]) => calls.push(args) }) } } } as any);
  hosts.agents.set("h:a", { key: "h:a", id: "a", hostId: "h", status: "running", provider: "claude", workspaceId: "w" } as any);
  const app = createApp(store, hosts, "token", "/missing");
  const request = (suffix = "", method = "GET", body?: unknown) => app.request("/api/hosts/h/agents/a/queue" + suffix, {
    method, headers: { authorization: "Bearer token", "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { hosts, driver, items, calls, request,
    stream: (signal: AbortSignal) => app.request("/api/hosts/h/agents/a/queue/stream", { signal, headers: { authorization: "Bearer token" } }),
    invalidate: () => { nullData = true; syncStatus = "error"; },
    syncStatus: (status: string) => { syncStatus = status; },
    change: () => { for (const fn of listeners) fn(); }, counts: () => ({ subscriptions, releases, reads }),
    native: (value: boolean) => { native = value; }, provider: (value: string) => { provider = value; },
    reason: (value?: typeof reason) => { reason = value; }, fail: () => { fail = true; }, offline: () => { connected = false; },
    upload: (image: boolean) => app.request("/api/hosts/h/agents/a/attachments", { method: "POST", headers: {
      authorization: "Bearer token", "x-file-name": image ? "image.png" : "note.txt", "content-type": image ? "image/png" : "text/plain",
    }, body: image ? new Uint8Array(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jZ1kAAAAASUVORK5CYII=", "base64")) : "note" }),
    close: () => { hosts.hostQueue.dispose(); app.dispose(); store.close(); rmSync(dir, { recursive: true, force: true }); },
  };
}

test("host queue watcher is on-demand, shared, mapped, and releases on last watcher/removal/dispose", async () => {
  const f = fixture();
  try {
    f.items.push({ id: "q", text: "hello", attachments: [{ type: "uploaded_file", fileName: "a.txt" }], images: [{}], providerSwitch: { provider: "pi", model: null, providerOptions: { secret: true } } });
    const q = f.hosts.hostQueue;
    assert.equal(f.counts().subscriptions, 0);
    assert.equal((await q.list("h", "a"))[0].source, "host");
    let updates = 0;
    const stop1 = q.watch("h", "a", () => updates++), stop2 = q.watch("h", "a", () => updates++);
    assert.equal(f.counts().subscriptions, 1);
    const item = (await q.list("h", "a"))[0];
    assert.deepEqual(item.attachmentNames, ["a.txt", "Image"]);
    assert.equal(item.held, true);
    assert.equal("providerOptions" in item.providerSwitch!, false);
    assert.equal(f.counts().reads, 1);
    f.change(); assert.equal(updates, 2);
    f.syncStatus("error"); f.change();
    assert.equal(f.counts().subscriptions, 1, "SDK owns retries; no replacement subscription leaks");
    await q.list("h", "a"); assert.equal(f.counts().reads, 2, "failed live snapshot uses one-shot read");
    f.syncStatus("ready"); f.change();
    assert.deepEqual(q.summary({ "h:w": { count: 2, paused: false } }), { "h:w": { count: 3, paused: true } });
    stop1(); assert.equal(f.counts().releases, 0);
    stop2(); stop2(); assert.equal(f.counts().releases, 1);
    assert.deepEqual(q.summary(), {});
    const stop3 = q.watch("h", "a", () => {});
    q.removeHost("h"); stop3(); assert.equal(f.counts().releases, 2);
    q.watch("h", "a", () => {}); q.dispose(); assert.equal(f.counts().releases, 3);
    f.offline(); assert.deepEqual(await q.list("h", "a"), []);
  } finally { f.close(); }
});

test("host capability gate requires both flags and every queue method", () => {
  const f = fixture();
  try {
    assert.equal(supportsHostMessageQueue(f.driver as never), true);
    for (const key of ["agentQueue", "listAgentQueue", "withdrawAgentQueueItem", "promoteAgentQueueItem"]) {
      assert.equal(supportsHostMessageQueue({ ...f.driver, [key]: undefined } as never), false);
    }
    for (const features of [{ agentMessageQueue: true }, { nonAgentMessageQueue: true }, {}])
      assert.equal(supportsHostMessageQueue({ ...f.driver, getLastServerInfoMessage: () => ({ features }) } as never), false);
    const q = new HostQueueWatcher(() => undefined, () => undefined);
    q.watch("h", "a", () => assert.fail()); q.dispose();
  } finally { f.close(); }
});

test("host enqueue forwards prepared images/files, while older hosts retain local queue and merged reads deduplicate", async () => {
  const f = fixture();
  try {
    const image = await (await f.upload(true)).json(), file = await (await f.upload(false)).json();
    const id = randomUUID();
    const response = await f.request("", "POST", { id, text: "native", attachmentIds: [image.id, file.id] });
    assert.equal(response.status, 201); assert.deepEqual(await response.json(), { ok: true, source: "host", deliveryStatus: "sent" });
    const retry = await f.request("", "POST", { id, text: "native", attachmentIds: [image.id, file.id] });
    assert.equal(retry.status, 200);
    assert.deepEqual(await retry.json(), { ok: true });
    assert.equal(f.calls.length, 1);
    const [agent, text, options] = f.calls[0];
    assert.equal(agent, "a"); assert.equal(text, "native"); assert.equal(options.messageId, id);
    assert.equal(options.activeTurnBehavior, "queue"); assert.equal(options.images.length, 1); assert.equal(options.attachments.length, 1);
    f.native(false);
    const local = randomUUID();
    assert.equal((await f.request("", "POST", { id: local, text: "legacy" })).status, 201);
    assert.equal(f.calls.length, 1);
    f.native(true); f.items.push({ id, text: "native" });
    let result = await (await f.request()).json();
    assert.deepEqual(result.map((m: any) => m.source), ["host", "local"]);
    f.items.push({ id: local, text: "duplicate" });
    result = await (await f.request()).json(); assert.equal(result.length, 2);
    assert.deepEqual(await (await f.request("/" + local, "DELETE")).json(), { ok: true, source: "local" });
  } finally { f.close(); }
});

test("host withdraw returns text; control and patch explain host-only restrictions", async () => {
  const f = fixture();
  try {
    f.items.push({ id: "q", text: "withdrawn text" });
    assert.deepEqual(await (await f.request("/q", "DELETE")).json(), { ok: true, source: "host", item: { id: "q", text: "withdrawn text" } });
    for (const [suffix, method, body] of [["/q/control", "POST", { action: "pause" }], ["/q", "PATCH", { text: "edit" }]] as const) {
      const response = await f.request(suffix, method, body); assert.equal(response.status, 409); assert.match((await response.json()).error, /[Hh]ost/);
    }
    for (const reason of ["already_dispatching", "not_found"] as const) {
      f.reason(reason);
      for (const [suffix, method] of [["/q", "DELETE"], ["/q/send", "POST"]]) {
        const response = await f.request(suffix, method); assert.equal(response.status, 409);
        assert.match((await response.json()).error, reason === "not_found" ? /removed or sent/ : /already being sent/);
      }
    }
  } finally { f.close(); }
});

test("host promote defaults to native steer, otherwise interrupt, and validates overrides", async () => {
  const f = fixture();
  try {
    assert.equal((await (await f.request("/q/send", "POST")).json()).behavior, "steer");
    assert.deepEqual(f.calls.at(-1), ["a", "q", "steer"]);
    assert.equal((await (await f.request("/q/send", "POST", { behavior: "interrupt" })).json()).behavior, "interrupt");
    f.provider("unknown");
    assert.equal((await (await f.request("/q/send", "POST", {})).json()).behavior, "interrupt");
    assert.equal((await f.request("/q/send", "POST", { behavior: "steer" })).status, 409);
    assert.equal((await f.request("/q/send", "POST", { behavior: "queue" })).status, 400);
  } finally { f.close(); }
});

test("native queue failures never expose upstream errors", async () => {
  const f = fixture();
  try {
    f.fail();
    for (const [suffix, method, body] of [["", "POST", { id: randomUUID(), text: "hello" }], ["/q", "DELETE", undefined], ["/q/send", "POST", {}]] as const) {
      const response = await f.request(suffix, method, body); assert.equal(response.status, 502);
      assert.doesNotMatch(await response.text(), /upstream secret/);
    }
  } finally { f.close(); }
});

test("queue SSE shares the host watch and cancels it on abort or body close", async () => {
  const f = fixture();
  const first = new AbortController(), second = new AbortController();
  try {
    f.items.push({ id: "stream-item", text: "host stream" });
    const response1 = await f.stream(first.signal), response2 = await f.stream(second.signal);
    assert.equal(f.counts().subscriptions, 1);
    const reader = response1.body!.getReader();
    let data = "";
    while (!data.includes("host stream")) {
      const chunk = await reader.read();
      assert.equal(chunk.done, false);
      data += new TextDecoder().decode(chunk.value);
    }
    assert.match(data, /host stream/);
    first.abort();
    assert.equal(f.counts().releases, 0);
    await response2.body!.cancel();
    assert.equal(f.counts().releases, 1);
    assert.deepEqual(f.hosts.hostQueue.summary(), {});
  } finally { first.abort(); second.abort(); f.close(); }
});


test("host queue clears authoritative null snapshots but retains transient data and maps dispatching", () => {
  const f = fixture();
  try {
    f.items.push({ id: "q", text: "sending", state: "dispatching" });
    const q = f.hosts.hostQueue;
    let updates = 0, summaries = 0;
    q.onChange(() => summaries++);
    q.watch("h", "a", () => updates++);
    assert.equal(q.snapshot("h", "a")[0].sending, true);
    f.syncStatus("error"); f.change();
    assert.equal(q.snapshot("h", "a").length, 1);
    assert.equal(q.summary()["h:w"].count, 1);
    const before = summaries;
    f.invalidate(); f.change();
    assert.deepEqual(q.snapshot("h", "a"), []);
    assert.deepEqual(q.summary(), {});
    assert.equal(updates, 2);
    assert.equal(summaries, before + 1);
  } finally { f.close(); }
});

test("native enqueue wakes timeline when the host delivers immediately", async () => {
  const f = fixture();
  try {
    const wakes: unknown[][] = [];
    f.hosts.wakeTimeline = (...args) => { wakes.push(args); };
    const response = await f.request("", "POST", { id: randomUUID(), text: "idle race" });
    assert.equal(response.status, 201);
    assert.equal((await response.json()).deliveryStatus, "sent");
    assert.deepEqual(wakes, [["h", "a", true]]);
  } finally { f.close(); }
});
