import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hosts } from "../src/server/hosts.ts";
import { Store } from "../src/server/store.ts";
import { createApp } from "../src/server/app.ts";

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "lp-m3b-")), store = new Store(dir), hosts = new Hosts();
  const features: Record<string, boolean> = { workspaceScriptTunnels: true, tunnelProviders: true, connectedClients: true, pluginRegistry: true, pluginRegistryScorecards: true };
  const calls: unknown[] = [];
  let failure = "";
  const tunnel = { exposureId: "e", providerId: "p", state: "ready", url: "https://example.com", stability: null, detail: null as string | null, error: null as string | null };
  const plugin: any = { id: "owner/plugin", name: "Plugin", description: "Test", categories: [], author: { github: "owner" }, repository: { url: "javascript:bad" }, updatedAt: "2026-01-01", artifact: { kind: "git", remote: "https://github.com/o/p", commit: "abc" }, links: [{ label: "good", url: "https://example.com" }, { label: "bad", url: "javascript:bad" }, { label: "http", url: "http://example.com" }], funding: [{ url: "https://github.com/sponsors/o" }, { url: "http://bad" }], requirements: { paseo: ">=0.19" } };
  const script = { scriptName: "dev", type: "service", hostname: "dev.localhost", port: 3000, lifecycle: "running", health: "healthy", tunnel };
  const action = async (input: unknown) => { calls.push(input); if (failure === "throw") throw Error("secret token"); return failure ? { error: "secret token" } : { requestId: "r", workspaceId: "w", script, scripts: [script], error: null }; };
  const driver: any = {
    getLastServerInfoMessage: () => ({ features }),
    listWorkspaceScripts: async () => ({ requestId: "r", workspaceId: "w", scripts: [script], error: null }),
    listTunnelProviders: async () => ({ providers: [{ id: "p", availability: { status: "available" } }] }),
    openWorkspaceScriptTunnel: action, closeWorkspaceScriptTunnel: action,
    startWorkspaceScriptWithStatus: action, stopWorkspaceScript: action,
    listConnectedClients: async () => ({ sessions: [{ sessionId: "s", principalId: "private", isCurrentSession: true, name: "Browser", platform: "web", clientType: "browser", appVersion: "1", transport: "relay", permissions: ["daemon.read"], connectedAt: "2026-01-01", socketCount: 1, viaSessionId: "private" }] }),
    listPluginRegistry: async () => ({ registry: { name: "Registry", url: "https://example.com" }, plugins: [plugin] }),
    getRegistryPlugin: async () => plugin,
    importAgent: async (input: unknown) => { calls.push(input); return { id: "a" }; },
  };
  hosts.clients.set("h", { driver } as any);
  const app = createApp(store, hosts, "token", "/missing");
  return { features, driver, plugin, calls, tunnel, fail: (value: string) => { failure = value; },
    request: (path: string, body?: unknown) => app.request("/api/hosts/h" + path, { method: body === undefined ? "GET" : "POST", headers: { authorization: "Bearer token", "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }),
    close: () => { app.dispose(); store.close(); rmSync(dir, { recursive: true, force: true }); },
  };
}

test("script tunnels preserve metadata, gate capabilities, validate providers and sanitize failures", async () => {
  const f = fixture(), scripts = "/workspaces/w/scripts", tunnel = scripts + "/dev/tunnel/";
  try {
    const list = await (await f.request(scripts)).json();
    assert.equal(list.canShareTunnels, true); assert.deepEqual(list.scripts[0].tunnel, f.tunnel);
    assert.equal((await (await f.request("/tunnel-providers")).json()).providers[0].id, "p");
    assert.equal((await f.request(tunnel + "open", { providerId: " p " })).status, 200);
    assert.deepEqual(f.calls[0], { workspaceId: "w", scriptName: "dev", providerId: "p" });
    assert.equal((await f.request(tunnel + "close", {})).status, 200);
    assert.deepEqual(f.calls[1], { workspaceId: "w", scriptName: "dev" });
    for (const providerId of ["", " ", "x".repeat(201), 1]) assert.equal((await f.request(tunnel + "open", { providerId })).status, 400);
    for (const action of ["open", "close"]) for (const failure of ["throw", "payload"]) {
      f.fail(failure); const res = await f.request(tunnel + action, { providerId: "p" });
      assert.equal(res.status, failure === "throw" ? 502 : 409); assert.doesNotMatch(await res.text(), /secret/);
    }
    f.features.workspaceScriptTunnels = false;
    assert.equal((await (await f.request(scripts)).json()).canShareTunnels, false);
    for (const action of ["open", "close"]) assert.equal((await f.request(tunnel + action, { providerId: "p" })).status, 409);
    f.features.tunnelProviders = false; assert.equal((await f.request("/tunnel-providers")).status, 409);
    f.features.workspaceScriptTunnels = true; f.driver.openWorkspaceScriptTunnel = undefined;
    assert.equal((await (await f.request(scripts)).json()).canShareTunnels, false);
    assert.equal((await f.request(tunnel + "open", { providerId: "p" })).status, 409);
    f.features.tunnelProviders = true; f.driver.listTunnelProviders = undefined;
    assert.equal((await f.request("/tunnel-providers")).status, 409);
  } finally { f.close(); }
});

test("every script response removes nested tunnel diagnostics while preserving public metadata", async () => {
  const f = fixture();
  try {
    f.tunnel.error = "secret-token credential=user:password https://private.internal/error";
    f.tunnel.detail = "secret-detail https://private.internal/detail?token=private-key";
    for (const action of ["", "/dev/start", "/dev/stop", "/dev/tunnel/open", "/dev/tunnel/close"]) {
      const response = await f.request("/workspaces/w/scripts" + action, action ? { providerId: "p" } : undefined);
      assert.equal(response.status, 200);
      const result = await response.json();
      assert.doesNotMatch(JSON.stringify(result), /secret-|credential|password|private.internal|private-key/);
      for (const script of [...result.scripts, ...(result.script ? [result.script] : [])]) {
        assert.equal(script.tunnel.url, "https://example.com");
        assert.equal(script.tunnel.exposureId, "e");
        assert.equal(script.tunnel.providerId, "p");
        assert.equal(script.tunnel.state, "ready");
        assert.equal(script.tunnel.detail, null);
        assert.equal(script.tunnel.error, "Tunnel unavailable. Check tunnel configuration on the host.");
      }
    }
    for (const url of ["javascript:bad", "data:text/html,bad", "//evil.example", "https://["]) {
      f.tunnel.url = url;
      assert.equal((await (await f.request("/workspaces/w/scripts")).json()).scripts[0].tunnel.url, null);
    }
  } finally { f.close(); }
});

test("connected clients project only public session fields and gate unsupported hosts", async () => {
  const f = fixture();
  try {
    const { sessions } = await (await f.request("/clients")).json();
    assert.equal(sessions[0].isCurrentSession, true); assert.equal(sessions[0].transport, "relay");
    assert.deepEqual(sessions[0].permissions, ["daemon.read"]);
    assert.equal(Object.keys(sessions[0]).length, 10); assert.equal(sessions[0].principalId, undefined); assert.equal(sessions[0].viaSessionId, undefined);
    f.features.connectedClients = false; assert.equal((await f.request("/clients")).status, 409);
    f.features.connectedClients = true; f.driver.listConnectedClients = undefined; assert.equal((await f.request("/clients")).status, 409);
  } finally { f.close(); }
});

test("plugin scorecards omit absent grades, resolve safe links and sanitize revision and review URLs", async () => {
  const f = fixture();
  try {
    let p = (await (await f.request("/plugin-registry")).json()).plugins[0];
    assert.equal(p.scorecard, undefined); assert.equal(p.repositoryUrl, ""); assert.equal(p.links.length, 1); assert.equal(p.funding.length, 1);
    f.plugin.scorecardSummary = { health: { grade: "good" }, review: { status: "passed_with_notes", score: 3, noteCount: 2 } };
    p = (await (await f.request("/plugin-registry")).json()).plugins[0];
    assert.equal(p.scorecard.health.grade, "good"); assert.equal(p.scorecard.review.noteCount, 2);
    f.plugin.health = { grade: "excellent", summary: "Healthy", signals: [{ id: "a", summary: "Works" }] };
    f.plugin.review = { status: "passed", score: 4, reviewUrl: "javascript:bad", policyUrl: "http://bad", notes: [], passed: [], capabilities: [] };
    f.plugin.history = [{ label: "v1", kind: "git", publishedAt: "2026-01-01", url: "http://bad", reviewUrl: "javascript:bad" }, { label: "v2", kind: "git", publishedAt: "2026-02-01", url: "https://example.com" }];
    p = await (await f.request("/plugin-registry/owner/plugin")).json();
    assert.equal(p.health.grade, "excellent"); assert.equal(p.scorecard.health.grade, "excellent"); assert.equal(p.review.reviewUrl, undefined); assert.equal(p.review.policyUrl, undefined);
    assert.equal(p.history.length, 2); assert.ok(p.history.some((r: any) => r.url === "https://example.com/"));
    assert.doesNotMatch(JSON.stringify(p), /javascript:|http:\/\//);
  } finally { f.close(); }
});

test("import session forwards newWorkspace only when opted in", async () => {
  const f = fixture();
  try {
    for (const newWorkspace of [true, false, undefined]) {
      assert.equal((await f.request("/import-session", { providerId: "claude", providerHandleId: "session", newWorkspace })).status, 201);
      assert.deepEqual(f.calls.at(-1), { providerId: "claude", providerHandleId: "session", ...(newWorkspace ? { newWorkspace: true } : {}) });
    }
  } finally { f.close(); }
});
