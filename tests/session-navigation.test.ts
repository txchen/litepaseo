import test from "node:test";
import assert from "node:assert/strict";
import { effectScope, ref } from "vue";
import { AGENT_PITCH, GROUP_PITCH, DirectoryStore } from "../src/web/directory-store.ts";
import { useMessageSearch } from "../src/web/use-message-search.ts";
import type { AgentSummary, HostState, WorkspaceSummary } from "../src/shared/wire.ts";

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

const online = () => [{ id: "a" }, { id: "b" }] as HostState[];
const agents = () => Array.from({ length: 16 }, (_, i) => ({ id: String(i), key: String(i), hostId: i === 0 ? "offline" : i % 2 ? "a" : "b" } as AgentSummary));

test("cross-host message search is explicit, bounded, and does not skip other sessions on a failure", async () => {
  const scope = effectScope(), q = ref("find me");
  let calls = 0, active = 0, peak = 0;
  const search = scope.run(() => useMessageSearch(() => q.value, agents, online, async url => {
    calls++;
    peak = Math.max(peak, ++active);
    await Promise.resolve(); active--;
    assert.match(url, /hosts\/[ab]\/agents\/\d+\/search\?q=find%20me/);
    if (url.includes("/agents/3/")) throw new Error("offline");
    return { epoch: "e", locations: [{ seq: 41, role: "user" }] };
  }))!;
  assert.equal(calls, 0);
  await search.search();
  assert.equal(calls, 12);
  assert.equal(peak, 3);
  assert.equal(search.matches.value.length, 11);
  assert.match(search.status.value, /1 failed/);
  await search.search();
  assert.equal(calls, 15);
  assert.equal(search.more.value, false);
  q.value = "other";
  assert.equal(search.matches.value.length, 0);
  scope.stop();
});

test("a dismissed or superseded search discards late answers and starts no further probes", async () => {
  const q = ref("a"), scope = effectScope();
  let calls = 0, release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  const search = scope.run(() => useMessageSearch(() => q.value, agents, online, async () => {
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
