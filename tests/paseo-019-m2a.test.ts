import test from "node:test";
import assert from "node:assert/strict";
import { Hono } from "hono";
import { Hosts } from "../src/server/hosts.ts";
import { registerHostSettings, projectProviderEntry } from "../src/server/host-settings.ts";
import { UsageService } from "../src/server/usage.ts";
import { buildPatch, fromDraft, toDraft } from "../src/web/host-settings-form.ts";
import { DEFAULT_DAEMON_TOOL_GROUPS, MutableDaemonConfigPatchSchema } from "@getpaseo/protocol/messages";

test("0.19 host-settings-form: tools, creation-only prompts, metadata instructions and shown models round trip", () => {
  const saved = {
    tools: { enabled: true, groups: { browser: false } },
    agentProfiles: [{ id: "review", name: "Review", provider: "claude", systemPrompt: "Review carefully" }],
    metadataGeneration: { providers: [], instructions: "Use concise titles" },
    providers: { claude: { shownModels: ["sonnet"] } },
  };
  const draft = toDraft(saved);
  assert.deepEqual(buildPatch(saved, draft), {});
  draft.values.tools.groups.browser = true;
  draft.agentProfiles![0]!.systemPrompt = "  ";
  draft.metadataInstructions = "  ";
  draft.providers.claude!.shownModels = [];
  const patch = buildPatch(saved, draft);
  assert.deepEqual(patch, {
    tools: { groups: { browser: true } },
    agentProfiles: [{ id: "review", name: "Review", provider: "claude" }],
    metadataGeneration: { instructions: "" },
    providers: { claude: { shownModels: [] } },
  });
  assert.equal(MutableDaemonConfigPatchSchema.safeParse(patch).success, true);
  draft.agentProfiles![0]!.systemPrompt = "  Be careful  ";
  assert.equal(fromDraft(draft).agentProfiles[0].systemPrompt, "Be careful");
  assert.deepEqual(DEFAULT_DAEMON_TOOL_GROUPS, { orchestration: true, schedules: true, changeRequests: true, browser: false });
  const empty = toDraft({});
  empty.metadataInstructions = "New instructions";
  assert.deepEqual(buildPatch({}, empty), { metadataGeneration: { providers: [], instructions: "New instructions" } });
});

test("0.19 host-settings routes: public projection, retention, feature gates and fast Tailscale status/confirmation", async () => {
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

const automatic = (remaining = 80) => ({ id: "claude-account", sourceId: "claude", sourceLabel: "Claude", account: { label: "Work" }, refresh: "automatic", fetchedAt: "2026-12-01T00:00:00Z", report: {
  status: "available", planLabel: "Enterprise", windows: [{ id: "week", label: "Week", remainingPct: remaining, resetsAt: "2026-12-07T00:00:00Z" }],
  balances: [{ id: "spend", label: "Spend", used: 20, limit: 100, unit: "usd" }],
  details: [{ id: "monthly", label: "Monthly spend", value: "$20", tone: "warning" }],
} });
const manual = () => ({ id: "antigravity-account", sourceId: "antigravity", sourceLabel: "Antigravity", account: {}, refresh: "manual", fetchedAt: "2026-12-01T00:00:00Z", report: { status: "not_fetched" } });
function usageFixture() {
  let transition: (previous: any, next: any) => void = () => {};
  let disposed = false;
  const calls: { host: string; options: any }[] = [];
  const clients = new Map([['a', {}], ['b', {}]]);
  const hosts = {
    clients, state: () => "connected", label: (id: string) => id.toUpperCase(),
    onTransition: (fn: typeof transition) => { transition = fn; return () => { disposed = true; }; },
    get: (host: string) => ({ driver: {
      getLastServerInfoMessage: () => ({ features: { usageSources: true } }),
      listUsageReports: async (options: any) => {
        calls.push({ host, options });
        if (options.reportIds?.includes("antigravity-account")) return { reports: [{ ...manual(), report: { status: "error", error: "Rate limited", retryAt: "2026-12-02T00:00:00Z" } }] };
        const reports = [automatic(), manual()];
        return { reports: options.reportIds ? reports.filter((r) => options.reportIds.includes(r.id)) : reports };
      },
    }, api: { providers: { listUsage: () => { throw new Error("Must not use legacy API"); } } } }),
  };
  return { hosts, calls, transition: (p: any, n: any) => transition(p, n), disposed: () => disposed };
}

test("0.19 usage: dedup, details/balances, not_fetched and targeted manual refresh without losing other reports", async () => {
  const fixture = usageFixture();
  let now = 1_000_000;
  const service = new UsageService(fixture.hosts as never, () => now);
  const first = await service.report();
  assert.equal(fixture.calls.length, 2);
  assert.ok(fixture.calls.every((c) => c.options.forceRefresh === false));
  assert.equal(first.accounts.length, 2);
  const claude = first.accounts.find((a) => a.providerId === "claude")!;
  assert.deepEqual(claude.hostIds, ["a", "b"]);
  assert.deepEqual(claude.hosts, ["A", "B"]);
  assert.equal(claude.details![0]!.tone, "warning");
  assert.equal(claude.balances![0]!.used, 20);
  assert.equal(first.accounts.find((a) => a.refresh === "manual")!.status, "not_fetched");
  await service.report();
  assert.equal(fixture.calls.length, 2);
  now += 31_000;
  await service.report(true);
  assert.ok(fixture.calls.slice(2).every((c) => c.options.forceRefresh && c.options.reportIds.join() === "claude-account"));
  const refreshed = await service.report(true, "antigravity-account", ["a"]);
  assert.deepEqual(fixture.calls.at(-1), { host: "a", options: { forceRefresh: true, reportIds: ["antigravity-account"] } });
  assert.equal(refreshed.accounts.find((a) => a.refresh === "manual")!.retryAt, "2026-12-02T00:00:00Z");
  assert.equal(refreshed.accounts.find((a) => a.providerId === "claude")!.details![0]!.value, "$20");
  service.dispose();
  assert.equal(fixture.disposed(), true);
});

test("0.19 usage: turn completion invalidates only its host, never polls in the background", async () => {
  const fixture = usageFixture();
  const service = new UsageService(fixture.hosts as never, () => 1_000_000);
  await service.report();
  fixture.transition({ hostId: "a", state: "running", turnActive: true }, { hostId: "a", state: "idle", turnActive: false });
  assert.equal(fixture.calls.length, 2);
  await service.report();
  assert.equal(fixture.calls.length, 3);
  assert.equal(fixture.calls.at(-1)!.host, "a");
  assert.deepEqual(fixture.calls.at(-1)!.options, { forceRefresh: true, reportIds: ["claude-account"] });
  fixture.transition({ hostId: "b", status: "running" }, { hostId: "b", status: "idle" });
  await service.report();
  assert.equal(fixture.calls.at(-1)!.host, "b");
  service.dispose();
});

test("0.19 usage: compatibility requires both capability and method; old daemons keep the legacy API", async () => {
  for (const driver of [
    { getLastServerInfoMessage: () => ({ features: {} }), listUsageReports: () => { throw new Error("Unsupported"); } },
    { getLastServerInfoMessage: () => ({ features: { usageSources: true } }) },
  ]) {
    let legacyCalls = 0;
    const hosts = {
      clients: new Map([["old", {}]]), state: () => "connected", label: () => "Old",
      onTransition: () => () => {},
      get: () => ({ driver, api: { providers: { listUsage: async () => {
        legacyCalls++;
        return { providers: [{ providerId: "claude", status: "available", windows: [{ id: "week", label: "Week", remainingPct: 50 }] }] };
      } } } }),
    };
    const service = new UsageService(hosts as never);
    assert.equal((await service.report()).accounts[0]!.windows[0]!.remainingPct, 50);
    assert.equal(legacyCalls, 1);
    service.dispose();
  }
});

test("0.19 usage: an in-flight pre-turn read cannot make a turn-invalidated cache fresh", async () => {
  const fixture = usageFixture();
  const original = fixture.hosts.get;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  fixture.hosts.get = (host: string) => {
    const client = original(host);
    const list = client.driver.listUsageReports;
    client.driver.listUsageReports = async (options: any) => { await gate; return list(options); };
    return client;
  };
  const service = new UsageService(fixture.hosts as never, () => 1_000_000);
  const first = service.report();
  fixture.transition({ hostId: "a", turnActive: true }, { hostId: "a", turnActive: false });
  release();
  await first;
  assert.equal(fixture.calls.length, 2);
  await service.report();
  assert.equal(fixture.calls.length, 3);
  assert.deepEqual(fixture.calls.at(-1), { host: "a", options: { forceRefresh: true, reportIds: ["claude-account"] } });
  service.dispose();
});

test("usage targeted refresh coalesces concurrent requests and enforces an independent cooldown", async () => {
  const f = usageFixture();
  let now = 1_000_000;
  const service = new UsageService(f.hosts as never, () => now);
  await service.report();
  await Promise.all(Array.from({ length: 5 }, () => service.report(true, "antigravity-account", ["a"])));
  assert.equal(f.calls.length, 3); // first manual fetch is immediate
  await service.report(true, "antigravity-account", ["a"]);
  assert.equal(f.calls.length, 3);
  now += 30_000;
  await service.report(true, "antigravity-account", ["a"]);
  assert.equal(f.calls.length, 4);
  service.dispose();
});

test("usage targeted manual refresh wins cross-host dedup while preserving turn-invalidated automatic freshness", async () => {
  const f = usageFixture();
  let now = 1_000_000;
  const service = new UsageService(f.hosts as never, () => now);
  const first = await service.report();
  const initialManual = first.accounts.find((a) => a.refresh === "manual")!;
  assert.equal(initialManual.status, "not_fetched");
  assert.deepEqual(initialManual.hostIds, ["a", "b"]);
  f.transition({ hostId: "a", turnActive: true }, { hostId: "a", turnActive: false });
  now += 1_000;
  const refreshed = await service.report(true, "antigravity-account", ["a"]);
  const refreshedManual = refreshed.accounts.find((a) => a.refresh === "manual")!;
  assert.equal(refreshedManual.status, "error");
  assert.equal(refreshedManual.error, "Rate limited");
  assert.equal(refreshedManual.retryAt, "2026-12-02T00:00:00Z");
  assert.deepEqual([...refreshedManual.hostIds].sort(), ["a", "b"]);
  assert.equal(refreshed.fetchedAt, new Date(now).toISOString());
  assert.equal(f.calls.length, 3);
  assert.deepEqual(f.calls.at(-1), { host: "a", options: { forceRefresh: true, reportIds: ["antigravity-account"] } });
  const subsequent = await service.report();
  assert.equal(subsequent.accounts.find((a) => a.refresh === "manual")!.error, "Rate limited");
  assert.equal(f.calls.length, 4);
  assert.deepEqual(f.calls.at(-1), { host: "a", options: { forceRefresh: true, reportIds: ["claude-account"] } });
  service.dispose();
});

test("usage targeted RPC errors retain unaffected cached reports", async () => {
  const f = usageFixture();
  f.hosts.clients.delete("b");
  const service = new UsageService(f.hosts as never);
  await service.report();
  const get = f.hosts.get;
  f.hosts.get = (id) => {
    const client = get(id);
    client.driver.listUsageReports = async () => { throw new Error("Offline"); };
    return client;
  };
  const report = await service.report(true, "antigravity-account", ["a"]);
  assert.equal(report.accounts.length, 2);
  assert.equal(report.accounts.find((a) => a.providerId === "claude")!.windows[0]!.remainingPct, 80);
  assert.equal(report.unavailableHosts[0]!.error, "Offline");
  service.dispose();
});

import { UsageReportEntrySchema } from "@getpaseo/protocol/messages";
test("usage unavailable protocol problems remain actionable accounts", async () => {
  const problems = [
    { kind: "expired", expiresAt: "2026-12-01T00:00:00Z", refreshedBy: "login" },
    { kind: "rejected", status: 403, refreshedBy: "login" },
    { kind: "no_quota", detail: "No credits on this plan" },
  ];
  const f = usageFixture();
  f.hosts.clients.delete("b");
  const get = f.hosts.get;
  f.hosts.get = (id) => {
    const client = get(id);
    client.driver.listUsageReports = async () => ({ reports: problems.map((problem) => UsageReportEntrySchema.parse({ ...manual(), id: problem.kind, report: { status: "unavailable", problem } })) }) as any;
    return client;
  };
  const service = new UsageService(f.hosts as never);
  const report = await service.report();
  assert.equal(report.accounts.length, 3);
  assert.deepEqual(report.accounts.map((a) => a.error).sort(), [
    "Credentials expired at 2026-12-01T00:00:00Z. Refresh with login.",
    "Credentials rejected (status 403). Refresh with login.",
    "No quota: No credits on this plan",
  ].sort());
  service.dispose();
});

test("host-settings tools absent defaults return to a clean draft after toggling", () => {
  const draft = toDraft({});
  draft.values.tools.enabled = false;
  assert.deepEqual(buildPatch({}, draft), { tools: { enabled: false } });
  draft.values.tools.enabled = true;
  assert.deepEqual(buildPatch({}, draft), {});
  draft.values.tools.groups.browser = true;
  draft.values.tools.groups.browser = false;
  assert.deepEqual(buildPatch({}, draft), {});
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
