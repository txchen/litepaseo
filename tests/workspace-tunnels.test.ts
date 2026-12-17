import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { hostRouteFixture } from "./host-route-fixture.ts";

function tunnelFixture(t: TestContext) {
  const features = { workspaceScriptTunnels: true, tunnelProviders: true };
  const calls: unknown[] = [];
  let failure = "";
  const tunnel = { exposureId: "e", providerId: "p", state: "ready", url: "https://example.com", stability: null, detail: null as string | null, error: null as string | null };
  const script = { scriptName: "dev", type: "service", hostname: "dev.localhost", port: 3000, lifecycle: "running", health: "healthy", tunnel };
  const action = async (input: unknown) => { calls.push(input); if (failure === "throw") throw Error("secret token"); return failure ? { error: "secret token" } : { requestId: "r", workspaceId: "w", script, scripts: [script], error: null }; };
  const { request, driver } = hostRouteFixture(t, {
    getLastServerInfoMessage: () => ({ features }),
    listWorkspaceScripts: async () => ({ requestId: "r", workspaceId: "w", scripts: [script], error: null }),
    listTunnelProviders: async () => ({ providers: [{ id: "p", availability: { status: "available" } }] }),
    openWorkspaceScriptTunnel: action, closeWorkspaceScriptTunnel: action,
    startWorkspaceScriptWithStatus: action, stopWorkspaceScript: action,
  });
  return { request, features, driver, calls, tunnel, fail: (value: string) => { failure = value; } };
}

test("script tunnels preserve metadata, gate capabilities, validate providers and sanitize failures", async (t) => {
  const f = tunnelFixture(t), scripts = "/workspaces/w/scripts", tunnel = scripts + "/dev/tunnel/";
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
});

test("every script response removes nested tunnel diagnostics while preserving public metadata", async (t) => {
  const f = tunnelFixture(t);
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
});
