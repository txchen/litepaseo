import test from "node:test";
import assert from "node:assert/strict";
import { effectScope, ref } from "vue";
import { AGENT_PITCH, GROUP_PITCH, DirectoryStore } from "../src/web/directory-store.ts";
import { useMessageSearch, type MessageSearchScope } from "../src/web/use-message-search.ts";
import type { AgentSummary, ArchivedWorkspaceSummary, HostState, WorkspaceSummary } from "../src/shared/wire.ts";

const thread = (key: string, state: WorkspaceSummary["state"]) => ({
  hostId: "a", key, id: key, project: "test", name: key, state, activityAt: 1,
} as WorkspaceSummary);

test("status groups virtualize boundary rows and maintain their counts after live changes", () => {
  const store = new DirectoryStore<WorkspaceSummary>();
  const agents = [thread("d", "done"), thread("r", "running"), thread("w", "waiting"), thread("u", "unread")];
  store.apply({ type: "snapshot", generation: "g", seq: 1, agents });
  const order = () => store.statusRows(0, store.statusHeight()).flatMap(r => r.kind === "item" ? r.key : []);
  assert.deepEqual(order(), ["r", "w", "u", "d"]);
  assert.equal(store.statusHeight(), 4 * (GROUP_PITCH + AGENT_PITCH));
  assert.deepEqual(store.statusRows(GROUP_PITCH, AGENT_PITCH).map(r => r.key), ["r"]);
  store.setFilter(w => w.state !== "done", null, true);
  assert.deepEqual(order(), ["r", "w", "u"]);
  store.apply({ type: "changes", generation: "g", seq: 2, changes: [
    { key: "w", value: thread("w", "done") }, { key: "d", value: thread("d", "needs_input") }, { key: "r", value: null },
  ] });
  assert.deepEqual(order(), ["d", "u"]);
  store.setFilter(null);
  assert.deepEqual(order(), ["d", "u", "w"]);
  store.apply({ type: "snapshot", generation: "g2", seq: 1, agents: [] });
  assert.equal(store.statusHeight(), 0);
});

const online = () => [{ id: "a", archivedAgentsFilter: true }, { id: "b", archivedAgentsFilter: false }] as HostState[];
const agents = () => Array.from({ length: 16 }, (_, i) => ({ id: String(i), key: String(i), hostId: i === 0 ? "offline" : i % 2 ? "a" : "b" } as AgentSummary));

test("cross-host active message search scans all online sessions with bounded concurrency and tolerates failures", async () => {
  const scope = effectScope(), q = ref("find me"), mode = ref<MessageSearchScope>("active");
  let calls = 0, active = 0, peak = 0;
  const search = scope.run(() => useMessageSearch(() => q.value, () => mode.value, agents, online, async url => {
    calls++;
    peak = Math.max(peak, ++active);
    await Promise.resolve(); active--;
    assert.match(url, /hosts\/[ab]\/agents\/\d+\/search\?q=find%20me/);
    if (url.includes("/agents/3/")) throw new Error("offline");
    return { epoch: "e", locations: [{ seq: 41, role: "user" }] };
  }))!;
  assert.equal(calls, 0);
  assert.equal(search.activeCount.value, 15);
  await search.search();
  assert.equal(calls, 15);
  assert.equal(peak, 3);
  assert.equal(search.matches.value.length, 14);
  assert.equal(search.matches.value[0]?.kind, "active");
  assert.match(search.status.value, /15 \/ 15 sessions · 14 matches · 1 failed/);
  assert.equal(search.more.value, false);
  q.value = "other";
  assert.equal(search.matches.value.length, 0);
  scope.stop();
});

test("message search can be cancelled midway, preserving found matches, and resumed", async () => {
  const scope = effectScope(), q = ref("needle"), mode = ref<MessageSearchScope>("active");
  let calls = 0;
  let releaseBatch!: () => void;
  const secondBatchGate = new Promise<void>(resolve => { releaseBatch = resolve; });
  let holdSecondBatch = true;
  const search = scope.run(() => useMessageSearch(() => q.value, () => mode.value, agents, online, async () => {
    calls++;
    if (calls > 3 && calls <= 6 && holdSecondBatch) await secondBatchGate;
    return { epoch: "e", locations: [{ seq: 7, role: "assistant" }] };
  }))!;
  const firstRun = search.search();
  // Wait for first batch (3) to finish and second batch (3) to pause.
  for (let i = 0; i < 10 && calls < 6; i++) await Promise.resolve();
  assert.equal(search.scanned.value, 3);
  assert.equal(search.matches.value.length, 3);
  assert.equal(search.busy.value, true);

  search.cancel();
  assert.equal(search.busy.value, false);
  assert.equal(search.cancelled.value, true);
  assert.equal(search.more.value, true);
  assert.equal(search.matches.value.length, 3);
  assert.match(search.status.value, /Cancelled/);

  holdSecondBatch = false;
  releaseBatch();
  await firstRun;
  // Cancelled in-flight batch must not append matches or advance scanned count.
  assert.equal(search.scanned.value, 3);
  assert.equal(search.matches.value.length, 3);

  // Resuming continues from index 3 and completes all 15 sessions.
  await search.search();
  assert.equal(search.scanned.value, 15);
  assert.equal(search.matches.value.length, 15);
  assert.equal(search.more.value, false);
  assert.equal(search.cancelled.value, false);
  scope.stop();
});

test("archived message search paginates through all archived agents on capable hosts", async () => {
  const scope = effectScope(), q = ref("legacy"), mode = ref<MessageSearchScope>("archived");
  const urls: string[] = [];
  const page1: ArchivedWorkspaceSummary[] = [
    { hostId: "a", workspaceId: "w1", id: "arch-1", name: "Old task", project: "repo", branch: null, archivedAt: "2026-12-01T00:00:00Z", provider: "codex", resumable: true },
    { hostId: "a", workspaceId: "w2", id: "arch-2", name: "Older task", project: "repo", branch: null, archivedAt: "2026-11-01T00:00:00Z", provider: "claude", resumable: false },
  ];
  const page2: ArchivedWorkspaceSummary[] = [
    // Duplicate arch-2 should be deduplicated; arch-3 is scanned on page 2.
    page1[1]!,
    { hostId: "a", workspaceId: "w3", id: "arch-3", name: "Oldest task", project: "repo", branch: null, archivedAt: "2026-10-01T00:00:00Z", provider: "codex", resumable: true },
  ];
  const search = scope.run(() => useMessageSearch(() => q.value, () => mode.value, agents, online, async url => {
    urls.push(url);
    if (url === "/hosts/a/archived-agents?paged=1") return { items: page1, nextCursor: "p2" };
    if (url === "/hosts/a/archived-agents?paged=1&cursor=p2") return { items: page2, nextCursor: null };
    if (url === "/hosts/a/agents/arch-1/search?q=legacy") return { epoch: "e1", locations: [{ seq: 12, role: "user" }] };
    if (url === "/hosts/a/agents/arch-2/search?q=legacy") return { epoch: "e2", locations: [] };
    if (url === "/hosts/a/agents/arch-3/search?q=legacy") return { epoch: "e3", locations: [{ seq: 4, role: "assistant" }] };
    throw new Error("unexpected url: " + url);
  }))!;
  assert.equal(search.archivedHostsCount.value, 1);
  await search.search();
  assert.deepEqual(urls, [
    "/hosts/a/archived-agents?paged=1",
    "/hosts/a/agents/arch-1/search?q=legacy",
    "/hosts/a/agents/arch-2/search?q=legacy",
    "/hosts/a/archived-agents?paged=1&cursor=p2",
    "/hosts/a/agents/arch-3/search?q=legacy",
  ]);
  assert.equal(search.scanned.value, 3);
  assert.equal(search.total.value, 3);
  assert.equal(search.hasMorePages.value, false);
  assert.equal(search.matches.value.length, 2);
  assert.equal(search.matches.value[0]?.kind === "archived" && search.matches.value[0].archived.id, "arch-1");
  assert.equal(search.matches.value[1]?.kind === "archived" && search.matches.value[1].archived.id, "arch-3");

  // Switching scope resets matches without needing a query change.
  mode.value = "active";
  assert.equal(search.matches.value.length, 0);
  assert.equal(search.scanned.value, 0);
  scope.stop();
});

test("a dismissed or superseded search discards late answers and starts no further probes", async () => {
  const q = ref("a"), mode = ref<MessageSearchScope>("active"), scope = effectScope();
  let calls = 0, release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  const search = scope.run(() => useMessageSearch(() => q.value, () => mode.value, agents, online, async () => {
    calls++; await wait; return { epoch: "e", locations: [{ seq: 1, role: "user" }] };
  }))!;
  const pending = search.search();
  q.value = "b";
  const replacement = search.search();
  assert.equal(calls, 3);
  q.value = "c";
  release(); await Promise.all([pending, replacement]);
  assert.equal(calls, 3);
  assert.equal(search.matches.value.length, 0);
  assert.equal(search.busy.value, false);
  scope.stop();
});

test("archived message search stops on multi-cursor cycles (A -> B -> A)", async () => {
  const scope = effectScope(), q = ref("cycle"), mode = ref<MessageSearchScope>("archived");
  let pageCalls = 0;
  const search = scope.run(() => useMessageSearch(() => q.value, () => mode.value, agents, online, async url => {
    if (url.startsWith("/hosts/a/archived-agents")) {
      pageCalls++;
      if (pageCalls > 5) throw new Error("infinite cursor loop");
      if (url === "/hosts/a/archived-agents?paged=1") return { items: [], nextCursor: "A" };
      if (url.endsWith("cursor=A")) return { items: [], nextCursor: "B" };
      if (url.endsWith("cursor=B")) return { items: [], nextCursor: "A" };
    }
    throw new Error("unexpected url: " + url);
  }))!;
  await search.search();
  assert.equal(pageCalls, 3);
  assert.equal(search.hasMorePages.value, false);
  assert.equal(search.busy.value, false);
  scope.stop();
});
