import test from "node:test";
import assert from "node:assert/strict";
import { UsageService } from "../src/server/usage.ts";

function sample(reset: string, label = "owner@example.org", id = "codex-1", planLabel = "pro") {
  return {
    id, sourceId: "codex", sourceLabel: "Codex", account: { label }, fetchedAt: "2026-12-12T01:00:00Z",
    report: {
      status: "available", planLabel,
      windows: [{ id: "weekly", label: "Weekly", remainingPct: 99, resetsAt: reset }],
      balances: [{ id: "credits", label: "Credits", remaining: 62500, unit: "credits" }],
    },
  };
}
function fixture(reports: ReturnType<typeof sample>[]) {
  const calls: { host: string; ids?: string[] }[] = [];
  const clients = new Map(reports.map((entry, i) => [String(i), entry]));
  const hosts = { clients, state: () => "connected", label: (id: string) => `Machine ${id}`,
    onTransition: () => () => {}, get: (host: string) => ({ driver: {
      getLastServerInfoMessage: () => ({ features: { usageSources: true } }),
      listUsageReports: async (options: { reportIds?: string[] }) => {
        calls.push({ host, ids: options.reportIds });
        return { reports: [clients.get(host)] };
      },
    } }),
  };
  return { calls, service: new UsageService(hosts as never) };
}

test("one subscription with clock skew: show freshest snapshot once, refresh both hosts", async () => {
  const newer = sample("2026-12-19T04:32:59Z"), older = sample("2026-12-19T04:33:00Z");
  newer.fetchedAt = "2026-12-12T01:02:00Z";
  newer.report.windows[0]!.remainingPct = 97;
  const { service, calls } = fixture([newer, older]);
  try {
    const { accounts } = await service.report();
    assert.equal(accounts.length, 1);
    const a = accounts[0]!;
    assert.deepEqual(a.hosts.sort(), ["Machine 0", "Machine 1"]);
    assert.equal(a.windows[0]!.remainingPct, 97);
    assert.equal(a.balances![0]!.remaining, 62500);
    await service.report(true, a.reportId, a.hostIds);
    assert.deepEqual(calls.slice(2), [{ host: "0", ids: ["codex-1"] }, { host: "1", ids: ["codex-1"] }]);
  } finally { service.dispose(); }
});

test("matching percentages alone never join different identities, plans or reset periods", async () => {
  const reset = "2026-12-19T04:32:19Z";
  const { service } = fixture([sample(reset), sample(reset, "second@example.org"), sample(reset, undefined, "codex-2"),
    sample(reset, undefined, undefined, "team"), sample("2026-12-19T05:32:19Z"), sample(reset, ""), sample("2026-12-19T04:32:20Z", "")]);
  try { assert.equal((await service.report()).accounts.length, 7); }
  finally { service.dispose(); }
});
