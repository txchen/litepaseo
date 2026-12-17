import test from "node:test";
import assert from "node:assert/strict";
import { UsageService } from "../src/server/usage.ts";
import { UsageReportEntrySchema } from "@getpaseo/protocol/messages";

test("UsageService forwards quota forecast fields and balances-only accounts (OpenRouter / Copilot)", async () => {
  const fakeHosts = {
    onTransition: () => () => {},
    clients: new Map([["h1", {}]]),
    state: () => "connected",
    label: () => "Local",
    get: () => ({
      driver: {},
      api: {
        providers: {
          listUsage: async () => ({
            providers: [
              {
                providerId: "claude",
                displayName: "Claude",
                status: "ok",
                planLabel: "Max",
                windows: [
                  {
                    id: "5h",
                    label: "5-hour",
                    shortLabel: "5h",
                    remainingPct: 40,
                    resetsAt: "2026-11-23T05:00:00Z",
                    durationSeconds: 18000,
                    runsOutAt: "2026-11-23T02:30:00Z",
                    shortfallPct: 35,
                    summary: true,
                    tone: "warning",
                  },
                ],
              },
              {
                providerId: "openrouter",
                displayName: "OpenRouter",
                status: "ok",
                planLabel: "API",
                windows: [],
                balances: [
                  { id: "credits", label: "Credits", used: 12.5, remaining: 37.5, limit: 50, unit: "usd", resetsAt: null, tone: "ok" },
                ],
              },
            ],
          }),
        },
      },
    }),
  };

  const svc = new UsageService(fakeHosts as never, () => Date.parse("2026-11-23T01:00:00Z"));
  const report = await svc.report();
  assert.equal(report.accounts.length, 2);

  const claude = report.accounts.find((a) => a.providerId === "claude")!;
  assert.equal(claude.windows[0]!.runsOutAt, "2026-11-23T02:30:00Z");
  assert.equal(claude.windows[0]!.shortfallPct, 35);
  assert.equal(claude.windows[0]!.durationSeconds, 18000);

  const openrouter = report.accounts.find((a) => a.providerId === "openrouter")!;
  assert.equal(openrouter.balances?.length, 1);
  assert.equal(openrouter.balances![0]!.unit, "usd");
  assert.equal(openrouter.balances![0]!.remaining, 37.5);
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

test("usage: dedup, details/balances, not_fetched and targeted manual refresh without losing other reports", async () => {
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

test("usage: turn completion invalidates only its host, never polls in the background", async () => {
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

test("usage: compatibility requires both capability and method; old daemons keep the legacy API", async () => {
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

test("usage: an in-flight pre-turn read cannot make a turn-invalidated cache fresh", async () => {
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
