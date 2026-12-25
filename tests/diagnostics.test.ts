import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connectionProblem, SLOW_OPEN_BUFFER_LIMIT, SlowOpenBuffer } from "../src/server/diagnostics.ts";
import { Hosts } from "../src/server/hosts.ts";
import { Store } from "../src/server/store.ts";
import { createApp } from "../src/server/app.ts";

test("connection diagnostics classify failures without exposing credentials or remote text", () => {
  for (const [message, code] of [["Password required", "password_required"], ["Incorrect password", "authentication_failed"], ["ECONNREFUSED", "refused"], ["ENOTFOUND", "dns"], ["connection timeout", "timeout"], ["protocol version mismatch", "incompatible"], ["TLS certificate", "tls"], ["TLS handshake failed", "tls"], ["WebSocket handshake rejected: unauthorized", "authentication_failed"], ["socket closed", "disconnected"]]) {
    const result = connectionProblem({ message: message + " https://user:SECRET@host/?token=PRIVATE prompt=CONFIDENTIAL" });
    assert.equal(result.code, code);
    assert.doesNotMatch(JSON.stringify(result), /SECRET|PRIVATE|CONFIDENTIAL/);
  }
});

test("host diagnostic state tracks retry and clears errors on reconnect", async () => {
  const hosts = new Hosts();
  const listeners: ((state: any) => void)[] = [];
  let state: any = { status: "idle" };
  const driver = {
    getConnectionState: () => state,
    subscribeConnectionStatus: (listener: any) => { listeners.push(listener); return () => {}; },
    getLastServerInfoMessage: () => null,
    observeAgents: () => ({ subscribe() {}, release: async () => {} }),
    close: async () => {},
  };
  hosts.attach("h", driver as never, { dispose: async () => {} } as never);
  const update = (next: any) => { state = next; for (const listener of listeners) listener(next); };
  update({ status: "disconnected", reason: "Incorrect password SECRET", nextRetryAt: "2026-12-01T00:00:00Z" });
  assert.equal(hosts.diagnostic("h")?.error?.code, "authentication_failed");
  assert.equal(hosts.diagnostic("h")?.nextRetryAt, "2026-12-01T00:00:00.000Z");
  update({ status: "connecting", attempt: 2 });
  assert.equal(hosts.diagnostic("h")?.attempt, 2);
  update({ status: "connected" });
  assert.ok(hosts.diagnostic("h")?.lastConnectedAt);
  assert.equal(hosts.diagnostic("h")?.error, undefined);
  await hosts.close();
});

test("Paseo 0.19 encryption and changed key diagnostics never echo remote details", () => {
  for (const [message, code] of [
    ["Relay credentials require E2EE", "relay_security"],
    ["Endpoint security handshake failed: rejected", "relay_security"],
    ["relay connection protected", "relay_security"],
    ["protected security mode required", "relay_security"],
    ["security downgrade refused", "relay_security"],
    ["protected handshake failed", "relay_security"],
    ["daemon public key mismatch", "host_key_changed"],
    ["host key changed", "host_key_changed"],
    ["daemon public key does not match", "host_key_changed"],
  ]) {
    const result = connectionProblem({ reason: `${message} https://SECRET@private/?token=PRIVATE` });
    assert.equal(result.code, code);
    assert.doesNotMatch(JSON.stringify(result), /SECRET|PRIVATE|https:/);
  }
});

test("SlowOpenBuffer keeps only the most recent bounded entries in reverse-chronological order", () => {
  const buffer = new SlowOpenBuffer();
  for (let i = 0; i < SLOW_OPEN_BUFFER_LIMIT + 5; i++) {
    buffer.push({
      time: new Date(1_700_000_000_000 + i * 1000).toISOString(),
      event: i % 2 === 0 ? "timeline_slow" : "timeline_slow_client",
      hostId: "h1",
      agentId: `a${i}`,
      totalMs: 3000 + i,
    });
  }
  assert.equal(buffer.size, SLOW_OPEN_BUFFER_LIMIT);
  const recent = buffer.recent();
  assert.equal(recent.length, SLOW_OPEN_BUFFER_LIMIT);
  assert.equal(recent[0]?.agentId, `a${SLOW_OPEN_BUFFER_LIMIT + 4}`);
  assert.equal(recent.at(-1)?.agentId, "a5");
});

test("GET /api/diagnostics requires auth, aggregates streams/hosts/slow-opens, and excludes secrets", async () => {
  const directory = mkdtempSync(join(tmpdir(), "litepaseo-diag-"));
  const store = new Store(directory);
  const hosts = new Hosts();
  const host = store.addHost("Build Box", "ws://user:SUPER_SECRET_PASS@10.0.0.9:6767/ws?password=SECRET_QUERY");
  const listeners: ((state: any) => void)[] = [];
  let connState: any = { status: "connected" };
  const driver = {
    getConnectionState: () => connState,
    subscribeConnectionStatus: (listener: any) => { listeners.push(listener); return () => {}; },
    getLastServerInfoMessage: () => ({ version: "0.21.6" }),
    observeAgents: () => ({ subscribe() {}, release: async () => {} }),
    fetchAgentTimeline: async () => ({
      epoch: "e1",
      reset: true,
      window: { minSeq: 0, maxSeq: 0, nextSeq: 1 },
      startCursor: null,
      endCursor: null,
      hasOlder: false,
      hasNewer: false,
      entries: [],
    }),
    close: async () => {},
  };
  hosts.attach(host.id, driver as never, { dispose: async () => {} } as never);
  const app = createApp(store, hosts, "SUPER_SECRET_TOKEN", directory);
  const originalWarn = console.warn;
  console.warn = () => {};
  try {
    // Unauthenticated request is rejected.
    const unauth = await app.request("/api/diagnostics");
    assert.equal(unauth.status, 401);

    // Watch a timeline and record both a server and a client slow open.
    const stopWatch = hosts.watchTimeline(host.id, "agent-1", () => {});
    hosts.recordSlowOpen({
      time: "2026-12-20T00:00:00.000Z",
      event: "timeline_slow",
      hostId: host.id,
      agentId: "agent-1",
      totalMs: 4200,
      fetchMs: 4100,
      attempts: 1,
      failures: 0,
      kind: "view",
      connectionAtStart: "connected",
    });
    const postRes = await app.request("/api/diagnostics/timeline-slow", {
      method: "POST",
      headers: { authorization: "Bearer SUPER_SECRET_TOKEN", "content-type": "application/json" },
      body: JSON.stringify({
        hostId: host.id,
        agentId: "agent-1",
        totalMs: 5100,
        connectedMs: 120,
        firstByteMs: 300,
        rowsMs: 4900,
        renderMs: 200,
        via: "latest",
        protocol: "h2",
        encoding: "br",
        maxGapMs: 4500,
        attempts: 1,
        hidden: false,
      }),
    });
    assert.equal(postRes.status, 200);

    // Simulate a reconnect backoff on the host.
    connState = { status: "disconnected", reason: "ECONNREFUSED SUPER_SECRET_PASS", nextRetryAt: "2026-12-20T00:05:00Z" };
    for (const listener of listeners) listener(connState);

    const res = await app.request("/api/diagnostics", {
      headers: { authorization: "Bearer SUPER_SECRET_TOKEN" },
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "no-store");
    const body = await res.json();
    const raw = JSON.stringify(body);
    assert.doesNotMatch(raw, /SUPER_SECRET_PASS|SECRET_QUERY|SUPER_SECRET_TOKEN|10\.0\.0\.9/);

    assert.equal(body.hosts.length, 1);
    assert.equal(body.hosts[0].label, "Build Box");
    assert.equal(body.hosts[0].state, "disconnected");
    assert.equal(body.hosts[0].diagnostic.error.code, "refused");
    assert.equal(body.hosts[0].diagnostic.nextRetryAt, "2026-12-20T00:05:00.000Z");

    assert.equal(body.streams.timelineViews, 1);
    assert.equal(body.streams.watchedTimelines, 1);
    assert.equal(body.streams.timelineWatchers, 1);
    assert.equal(body.streams.directory, 0);

    assert.equal(body.slowOpens.length, 2);
    assert.equal(body.slowOpens[0].event, "timeline_slow_client");
    assert.equal(body.slowOpens[0].protocol, "h2");
    assert.equal(body.slowOpens[0].maxGapMs, 4500);
    assert.equal(body.slowOpens[1].event, "timeline_slow");
    assert.equal(body.slowOpens[1].fetchMs, 4100);

    stopWatch();
  } finally {
    console.warn = originalWarn;
    app.dispose();
    await hosts.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
