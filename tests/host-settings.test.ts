import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/server/store.ts";
import { Hosts } from "../src/server/hosts.ts";
import { createApp } from "../src/server/app.ts";
import { replacementReady, runLifecycle, type LifecycleJob } from "../src/server/host-lifecycle.ts";
import { Hono } from "hono";
import { registerHostSettings, projectProviderEntry } from "../src/server/host-settings.ts";
import { hostRouteFixture } from "./host-route-fixture.ts";
import { parseHostTarget } from "@getpaseo/protocol/host-target";
import { withHostPassword } from "../src/server/directory-routes.ts";

test("host settings authenticate, isolate hosts, preserve secrets, reject stale/unsupported patches", async () => {
  const dir = mkdtempSync(join(tmpdir(), "lp-host-settings-")),
    store = new Store(dir),
    hosts = new Hosts();
  const configs: Record<string, any> = {
    a: {
      mcp: { injectIntoAgents: true },
      appendSystemPrompt: "original",
      providers: { codex: { enabled: true, env: { API_KEY: "secret" } } },
      features: { voiceMode: { secret: "voice-secret" } },
    },
    b: { appendSystemPrompt: "other" },
  };
  const calls: any[] = [];
  for (const id of ["a", "b"])
    hosts.clients.set(id, {
      driver: {
        getDaemonConfig: async () => ({ config: configs[id] }),
        getLastServerInfoMessage: () => ({ version: "0.15.3", features: { agentProfiles: true } }),
        patchDaemonConfig: async (patch: any) => {
          calls.push([id, patch]);
          configs[id] = { ...configs[id], ...patch };
        },
      },
    } as never);
  const app = createApp(store, hosts, "test-token", "/missing");
  const request = (id: string, body?: unknown) =>
    app.request(`/api/hosts/${id}/settings`, {
      method: body ? "PATCH" : "GET",
      headers: { authorization: "Bearer test-token", "content-type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
  try {
    assert.equal((await app.request("/api/hosts/a/settings")).status, 401);
    const first = await (await request("a")).json();
    assert.ok(!JSON.stringify(first).includes("secret"));
    assert.equal(
      (await request("a", { revision: first.revision, patch: { appendSystemPrompt: "changed" } }))
        .status,
      200,
    );
    assert.equal(configs.b.appendSystemPrompt, "other");
    assert.equal(configs.a.providers.codex.env.API_KEY, "secret");
    assert.equal(
      (await request("a", { revision: first.revision, patch: { appendSystemPrompt: "stale" } }))
        .status,
      409,
    );
    const current = await (await request("a")).json();
    assert.equal(
      (await request("a", { revision: current.revision, patch: { idleRuntimeCleanup: true } }))
        .status,
      409,
    );
    assert.equal(
      (await request("a", { revision: current.revision, patch: { features: { dictation: {} } } }))
        .status,
      400,
    );
    assert.equal(
      (
        await request("a", {
          revision: current.revision,
          patch: { providers: { codex: { env: { API_KEY: "new" } } } },
        })
      ).status,
      400,
    );
    assert.equal(calls.length, 1);
  } finally {
    app.dispose();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("restart verification requires a replacement worker and the installed version", () => {
  const previous = { serverId: "host", pid: 1, startedAt: "old" };
  assert.equal(replacementReady(previous, { ...previous, version: "new" }, "new"), false);
  assert.equal(replacementReady(previous, { ...previous, pid: 2, version: "new" }, "new"), true);
  assert.equal(
    replacementReady(previous, { ...previous, startedAt: "new", version: "new" }, "new"),
    true,
  );
  assert.throws(
    () => replacementReady(previous, { ...previous, pid: 2, version: "old" }, "new"),
    /Installed new/,
  );
  assert.throws(
    () => replacementReady(previous, { ...previous, pid: 2, serverId: "other" }),
    /identity/,
  );
});

test("remote update checks package success and replacement before reporting complete", async () => {
  for (const success of [false, true]) {
    let reads = 0,
      cleaned = false;
    const hosts = new Hosts();
    hosts.clients.set("a", {
      driver: {
        getDaemonStatus: async () => ({
          serverId: "a",
          pid: ++reads,
          version: reads === 1 ? "old" : null,
        }),
        getLastServerInfoMessage: () => ({version: "new"}),
        getConnectionState: () => ({ status: "connected" }),
        on: () => () => {
          cleaned = true;
        },
        updateDaemon: async () => ({
          success,
          newVersion: "new",
          error: success ? null : "install failed",
        }),
      },
    } as never);
    const job: LifecycleJob = { action: "update", state: "running", phase: "Starting" };
    await runLifecycle(hosts, "a", job);
    assert.equal(job.state, success ? "complete" : "failed");
    assert.equal(reads, success ? 2 : 1);
    assert.equal(cleaned, true);
    if (success) assert.equal(job.version, "new");
  }
});

test("settings list every provider and refresh re-fetches catalogues once per request", async () => {
  const dir = mkdtempSync(join(tmpdir(), "lp-host-providers-")),
    store = new Store(dir),
    hosts = new Hosts();
  let models = [{ id: "old", label: "Old" }];
  const refreshes: unknown[] = [];
  hosts.clients.set("a", {
    driver: {},
    api: {
      providers: {
        snapshot: async () => ({
          entries: [
            { provider: "codex", status: "ready", enabled: true, label: "Codex", fetchedAt: "2026-11-15T00:00:00Z", models },
            { provider: "claude", status: "unavailable", enabled: false },
          ],
        }),
        refresh: async (options: unknown) => {
          refreshes.push(options);
          await new Promise((r) => setTimeout(r, 20));
          models = [...models, { id: "new", label: "New", isSelectable: true } as never];
          return { acknowledged: true };
        },
      },
    },
  } as never);
  const app = createApp(store, hosts, "test-token", "/missing");
  const call = (path: string, body?: unknown) =>
    app.request(`/api/hosts/a/settings/providers${path}`, {
      method: body ? "POST" : "GET",
      headers: { authorization: "Bearer test-token", "content-type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
  try {
    const listed = await (await call("")).json();
    assert.deepEqual(listed.map((p: any) => [p.id, p.enabled, p.status]), [
      ["codex", true, "ready"],
      ["claude", false, "unavailable"],
    ]);
    assert.equal(listed[0].fetchedAt, "2026-11-15T00:00:00Z");
    const [first, second] = await Promise.all([call("/refresh", { providers: ["codex"] }), call("/refresh", { providers: ["codex"] })]);
    assert.equal(refreshes.length, 1, "concurrent refreshes of the same providers coalesce");
    assert.deepEqual(refreshes[0], { providers: ["codex"] });
    const after = await first.json();
    assert.deepEqual(after[0].models.map((m: any) => m.id), ["old", "new"]);
    assert.equal(second.status, 200);
    await call("/refresh", {});
    assert.deepEqual(refreshes[1], {});
  } finally {
    app.dispose();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("custom providers can be removed; built-ins and unsupported hosts refuse", async () => {
  const dir = mkdtempSync(join(tmpdir(), "lp-host-remove-")),
    store = new Store(dir),
    hosts = new Hosts();
  let config: Record<string, any> = { providers: { codex: { enabled: true }, mine: { extends: "codex", label: "Mine" } } };
  let removal = true;
  const patches: any[] = [];
  hosts.clients.set("a", {
    driver: {
      getDaemonConfig: async () => ({ config }),
      getLastServerInfoMessage: () => ({ features: { providerRemoval: removal } }),
      patchDaemonConfig: async (patch: any) => {
        patches.push(patch);
        const providers = { ...config.providers };
        for (const id of patch.removeProviders ?? []) delete providers[id];
        config = { ...config, providers };
      },
    },
  } as never);
  const app = createApp(store, hosts, "test-token", "/missing");
  const request = (body?: unknown) =>
    app.request(`/api/hosts/a/settings`, {
      method: body ? "PATCH" : "GET",
      headers: { authorization: "Bearer test-token", "content-type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
  try {
    let { revision } = await (await request()).json();
    assert.equal((await request({ revision, patch: { removeProviders: ["codex"] } })).status, 400);
    removal = false;
    assert.equal((await request({ revision, patch: { removeProviders: ["mine"] } })).status, 409);
    removal = true;
    assert.equal(
      (await request({ revision, patch: { removeProviders: ["mine"], providers: { mine: { label: "x" } } } })).status,
      400,
    );
    assert.equal(patches.length, 0);
    const saved = await request({ revision, patch: { removeProviders: ["mine"] } });
    assert.equal(saved.status, 200);
    assert.deepEqual(patches, [{ removeProviders: ["mine"] }]);
    assert.equal((await saved.json()).config.providers.mine, undefined);
  } finally {
    app.dispose();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("profile shortcut validates, serializes, preserves profiles and sanitizes failures", async () => {
  const dir = mkdtempSync(join(tmpdir(), "lp-profiles-")), store = new Store(dir), hosts = new Hosts();
  let config: any = { agentProfiles: [{ id: "review", name: "Original", provider: "codex" }] };
  let supported = true, fail = false, retain = true;
  hosts.clients.set("a", { driver: {
    getLastServerInfoMessage: () => ({ features: { agentProfiles: supported } }),
    getDaemonConfig: async () => { if (fail) throw new Error("secret diagnostic"); return { config }; },
    patchDaemonConfig: async (patch: any) => { await new Promise(r => setTimeout(r, 5)); if (retain) config = { ...config, ...patch }; },
  } } as never);
  const app = createApp(store, hosts, "test-token", "/missing");
  const post = (body: unknown) => app.request("/api/hosts/a/profiles", { method: "POST", headers: { authorization: "Bearer test-token", "content-type": "application/json" }, body: JSON.stringify(body) });
  try {
    assert.equal((await app.request("/api/hosts/a/profiles", { method: "POST" })).status, 401);
    for (const body of [{ name: " ", provider: "codex" }, { name: "x", provider: "codex", extra: true }, { name: "x", provider: "codex", model: "" }]) assert.equal((await post(body)).status, 400);
    const results = await Promise.all([post({ name: "Review", provider: "codex", model: "m" }), post({ name: "Second", provider: "pi" })]);
    assert.deepEqual(results.map(r => r.status), [201, 201]);
    assert.equal((await results[0].json()).profile.id, "review-2");
    assert.equal(config.agentProfiles.length, 3);
    const headers = { authorization: "Bearer test-token", "content-type": "application/json" };
    const snapshot = await (await app.request("/api/hosts/a/settings", { headers })).json();
    const [created, stale] = await Promise.all([
      post({ name: "Concurrent", provider: "codex" }),
      app.request("/api/hosts/a/settings", { method: "PATCH", headers, body: JSON.stringify({ revision: snapshot.revision, patch: { agentProfiles: [] } }) }),
    ]);
    assert.equal(created.status, 201);
    assert.equal(stale.status, 409, "settings edits wait for profile creation and detect the changed revision");
    assert.equal(config.agentProfiles.length, 4);
    assert.equal((await post({ name: " REVIEW ", provider: "pi" })).status, 409);
    for (const [name, id] of [["!!!", "profile"], ["???", "profile-2"], ["...", "profile-3"], ["Café", "caf"]]) {
      const response = await post({ name, provider: "pi" });
      assert.equal(response.status, 201);
      assert.deepEqual((await response.json()).profile, { id, name, provider: "pi" });
      assert.ok(config.agentProfiles.some((profile: any) => profile.id === id && profile.name === name));
    }
    supported = false;
    assert.equal((await post({ name: "Third", provider: "pi" })).status, 409);
    supported = true; retain = false;
    assert.equal((await post({ name: "Third", provider: "pi" })).status, 409);
    fail = true;
    const failed = await post({ name: "Third", provider: "pi" });
    assert.equal(failed.status, 502);
    assert.ok(!(await failed.text()).includes("secret"));
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});

test("projectProviderEntry retains safe http(s) docsUrl and drops unsafe schemes", () => {
  const safe = projectProviderEntry({
    provider: "claude",
    status: "available",
    docsUrl: "https://paseo.sh/docs/supported-providers/claude",
    models: [],
    modes: [],
  });
  assert.equal(safe.docsUrl, "https://paseo.sh/docs/supported-providers/claude");

  const unsafe = projectProviderEntry({
    provider: "custom",
    status: "available",
    docsUrl: "javascript:alert(1)",
    models: [],
    modes: [],
  });
  assert.equal(unsafe.docsUrl, undefined);
});

test("host-settings routes: public projection, retention, feature gates and fast Tailscale status/confirmation", async () => {
  const hosts = new Hosts();
  const features: Record<string, boolean> = { daemonToolsConfig: true, tailscale: true, providerShownModels: true, metadataGenerationInstructions: true };
  let config: any = { tools: { enabled: true }, providers: { claude: { env: { SECRET: "hidden" }, shownModels: ["old"] } }, metadataGeneration: { providers: [], instructions: "Old" } };
  const calls: unknown[] = [];
  let fail = false;
  hosts.clients.set("a", { driver: {
    getLastServerInfoMessage: () => ({ features }),
    getDaemonConfig: async () => ({ config }),
    patchDaemonConfig: async (patch: any) => { config = { ...config, ...patch }; },
    getDaemonStatus: async (options: unknown) => { calls.push(options); return { tailscale: { state: "on", ip: "100.0.0.1", address: null } }; },
    setTailscaleEnabled: async (enabled: boolean, confirmed?: boolean) => {
      calls.push({ enabled, confirmed });
      if (fail) throw new Error("Locked by launch");
      return { confirmationRequired: !enabled && !confirmed, tailscale: { state: enabled ? "on" : confirmed ? "off" : "on", ip: null, address: null }, extraListeners: [] };
    },
  } } as never);
  const app = new Hono();
  const stop = registerHostSettings(app, hosts);
  const request = (path: string, body?: unknown, method = "POST") => app.request("/api/hosts/a/" + path, body === undefined ? {} : { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  try {
    const initial = await (await request("settings")).json();
    assert.ok(!JSON.stringify(initial).includes("hidden"));
    assert.deepEqual(initial.config.providers.claude.shownModels, ["old"]);
    const patch = { tools: { enabled: false, groups: { browser: true } }, metadataGeneration: { instructions: "" }, providers: { claude: { shownModels: [] } } };
    assert.equal((await request("settings", { revision: initial.revision, patch }, "PATCH")).status, 200);
    features.daemonToolsConfig = false;
    const current = await (await request("settings")).json();
    assert.equal((await request("settings", { revision: current.revision, patch: { tools: { enabled: true } } }, "PATCH")).status, 409);
    await request("status?includeProviders=0");
    assert.deepEqual(calls.at(-1), { includeProviders: false });
    assert.equal((await (await request("tailscale", { enabled: false })).json()).confirmationRequired, true);
    assert.equal((await (await request("tailscale", { enabled: false, confirmed: true })).json()).tailscale.state, "off");
    fail = true;
    assert.equal((await request("tailscale", { enabled: true })).status, 409);
    features.tailscale = false;
    assert.equal((await request("tailscale", { enabled: true })).status, 409);
    const provider = projectProviderEntry({ provider: "claude", shownModels: ["old"], models: [{ id: "old", label: "Old", legacy: true }, { id: "new", label: "New" }] });
    assert.deepEqual(provider.shownModels, ["old"]);
    assert.equal(provider.models[0]!.legacy, true);
    assert.equal(provider.models[1]!.legacy, undefined);
  } finally { stop(); }
});

test("host-settings empty clears tolerate daemon omission but reject stale values", async () => {
  for (const omit of [true, false]) {
    const hosts = new Hosts();
    let config: any = { metadataGeneration: { instructions: "old" }, providers: { claude: { shownModels: ["old"] } } };
    hosts.clients.set("a", { driver: {
      getLastServerInfoMessage: () => ({ features: { metadataGenerationInstructions: true, providerShownModels: true } }),
      getDaemonConfig: async () => ({ config }),
      patchDaemonConfig: async () => { if (omit) config = {}; },
    } } as never);
    const app = new Hono();
    const stop = registerHostSettings(app, hosts);
    for (const patch of [{ metadataGeneration: { instructions: "" } }, { providers: { claude: { shownModels: [] } } }]) {
      const initial = await (await app.request("/api/hosts/a/settings")).json();
      const response = await app.request("/api/hosts/a/settings", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ revision: initial.revision, patch }) });
      assert.equal(response.status, omit ? 200 : 409);
    }
    stop();
  }
});

test("password changes preserve endpoints and never turn IPC into a network connection", () => {
  for (const address of ["6767", "wss://example.org/ws?password=old&extra=1", "ssh://user@host:2222?daemonPort=6789"]) {
    const updated = withHostPassword(address, "a&b#c+?")!;
    const { description: _, ...target } = parseHostTarget(updated);
    const { description: __, ...original } = parseHostTarget(address);
    assert.deepEqual(target, { ...original, password: "a&b#c+?" });
    assert.equal(parseHostTarget(withHostPassword(updated, null)!).password, undefined);
  }
  assert.equal(withHostPassword("unix:///tmp/daemon.sock", "secret"), null);
});

test("connected clients project only public session fields and gate unsupported hosts", async (t) => {
  const features = { connectedClients: true };
  const f = hostRouteFixture(t, {
    getLastServerInfoMessage: () => ({ features }),
    listConnectedClients: async () => ({ sessions: [{ sessionId: "s", principalId: "private", isCurrentSession: true, name: "Browser", platform: "web", clientType: "browser", appVersion: "1", transport: "relay", permissions: ["daemon.read"], connectedAt: "2026-01-01", socketCount: 1, viaSessionId: "private" }] }),
  });
  const { sessions } = await (await f.request("/clients")).json();
  assert.equal(sessions[0].isCurrentSession, true); assert.equal(sessions[0].transport, "relay");
  assert.deepEqual(sessions[0].permissions, ["daemon.read"]);
  assert.equal(Object.keys(sessions[0]).length, 10); assert.equal(sessions[0].principalId, undefined); assert.equal(sessions[0].viaSessionId, undefined);
  features.connectedClients = false; assert.equal((await f.request("/clients")).status, 409);
  features.connectedClients = true; f.driver.listConnectedClients = undefined; assert.equal((await f.request("/clients")).status, 409);
});
