import assert from "node:assert/strict";
import { test } from "node:test";
import type { AgentSummary, AgentState, TimelineSnapshot, WorkspaceSummary } from "../src/shared/wire.ts";
import { boardCounts } from "../src/web/board-counts.ts";
import { archivedAgent, navigable, boardCard, boardOptions, contextUsage, conversationSnippet, defaultBoardFilters, densities, deriveBoard, groupSubagents, highlightParts, preset, tokenBreakdown, widths, type BoardFilters, type BoardSort } from "../src/web/agent-board.ts";
import { deriveWorkspaceAgentState, summarize, summarizeWorkspace } from "../src/server/host-directory.ts";
import { DirectoryStore } from "../src/web/directory-store.ts";

const DAY = 86_400_000, NOW = 1_770_000_000_000;
function agent(id: string, state: AgentState = "done", patch: Partial<AgentSummary> = {}): AgentSummary {
  const hostId = patch.hostId ?? "alpha";
  return { key: `${hostId}:${id}`, id, hostId, state, workspaceId: "workspace", title: id, status: "idle", provider: "codex",
    cwd: "/code", project: "Fallback", projectKey: null, activityAt: NOW, unread: state === "unread", attention: state === "needs_input",
    lastError: null, pendingPermissions: [], ...patch };
}
const workspace: WorkspaceSummary = { id: "workspace", key: "alpha:workspace", hostId: "alpha", name: "Live Console", title: null,
  project: "Mission Control", projectKey: "mission", projectId: "mission", projectCustomName: null, projectIconRevision: null,
  rootPath: "/code", directory: "/code/live", kind: "local_checkout", branch: "work/kanban", pinnedAt: 0, activityAt: NOW,
  state: "done", attention: false, unread: false, labels: ["Ready", "Work in progress"] };
const cards = [boardCard(agent("Fix accessibility", "needs_input", { model: "gpt-5.4" }), workspace),
  boardCard(agent("Run checks", "running", { hostId: "beta", provider: "claude", project: "CI" })),
  boardCard(agent("Legacy review", "failed", { activityAt: 1 }), workspace),
  boardCard(agent("Legacy done", "done", { activityAt: 1, hostId: "beta" })),
  boardCard(agent("Yesterday", "done", { activityAt: NOW - DAY }), workspace),
  boardCard(agent("Last week", "done", { activityAt: NOW - 7 * DAY })),
  boardCard(agent("Older", "done", { activityAt: NOW - 8 * DAY }))];
const board = (list = cards, filters: Partial<BoardFilters> = {}, sort: BoardSort = "recent", hideSettled = false) =>
  deriveBoard(list, { ...defaultBoardFilters(), ...filters }, sort, hideSettled, NOW);
const names = (result: ReturnType<typeof board>) => result.lanes.flatMap(({ cards }) => cards.map(({ agent }) => agent.title));

test("search is case-insensitive and can match a title, project, workspace, branch, provider, model or label", () => {
  for (const query of [" accessibility ", "CONTROL", "live console", "work/kanban", "codex", "gpt-5.4", "work in progress"]) {
    assert.ok(names(board(cards, { query })).includes("Fix accessibility"), query);
  }
  assert.deepEqual(names(board(cards, { query: "CLAUDE" })), ["Run checks"]);
  assert.equal(board(cards, { query: "  " }).hasActiveFilters, false);
  assert.deepEqual(boardOptions(cards), { projects: ["CI", "Fallback", "Mission Control"], labels: ["Ready", "Work in progress"], providers: ["claude", "codex"] });
});

test("filters combine and hidden counts are both total and per lane", () => {
  const result = board(cards, { hostId: "alpha", project: "Mission Control", provider: "codex", label: "Ready", query: "fix" });
  assert.deepEqual(names(result), ["Fix accessibility"]);
  assert.equal(result.matching, 1);
  assert.equal(result.hidden, 6);
  assert.equal(result.hasActiveFilters, true);
  assert.deepEqual(result.lanes.map(({ hidden }) => hidden), [0, 1, 1, 4]);
  assert.equal(board(cards, { label: "Ready", hostId: "beta" }).matching, 0);
  assert.equal(board(cards, { project: "CI" }).matching, 1);
  assert.equal(board(cards, { provider: "codex" }).matching, 6);
  assert.equal(board().hasActiveFilters, false);
});

test("Done windows include the exact cutoff and never hide a pending, running or review card", () => {
  assert.deepEqual(names(board(cards, { doneWindow: "24h" })), ["Fix accessibility", "Run checks", "Legacy review", "Yesterday"]);
  assert.deepEqual(names(board(cards, { doneWindow: "7d" })), ["Fix accessibility", "Run checks", "Legacy review", "Yesterday", "Last week"]);
  assert.equal(board().matching, cards.length);
  assert.equal(board(cards, { doneWindow: "24h" }).lanes.at(-1)?.hidden, 3);
});

test("sorts each lane independently with stable tie-breaks and context by ratio, not raw tokens", () => {
  const list = [boardCard(agent("Bravo", "done", { activityAt: 20, project: "Zeta", contextUsed: 1000, contextMax: 2000 })),
    boardCard(agent("Alpha", "done", { activityAt: 3, project: "Yankee", contextUsed: 95, contextMax: 100 })),
    boardCard(agent("Charlie", "done", { activityAt: 12, project: "Aardvark" })),
    boardCard(agent("Delta", "running", { activityAt: 2 }))];
  const expected = {
    recent: ["Bravo", "Charlie", "Alpha"], oldest: ["Alpha", "Charlie", "Bravo"], project: ["Charlie", "Alpha", "Bravo"],
    title: ["Alpha", "Bravo", "Charlie"], context: ["Alpha", "Bravo", "Charlie"],
  };
  for (const sort of Object.keys(expected) as BoardSort[]) assert.deepEqual(names(board(list, {}, sort)), ["Delta", ...expected[sort]]);
  assert.deepEqual(names(board([boardCard(agent("z")), boardCard(agent("a"))])), ["a", "z"]);
  assert.equal(board(list, {}, "oldest").hasActiveFilters, false);
});

test("delegation is host scoped; nesting keeps urgent children and children without a matching parent visible", () => {
  const list = [boardCard(agent("parent")), boardCard(agent("parent", "done", { hostId: "beta" })),
    ...(["done", "unread", "running", "needs_input", "failed"] as const).map((state) => boardCard(agent(state, state, { parentAgentId: "parent" }))),
    boardCard(agent("grandchild", "done", { parentAgentId: "done" })),
    boardCard(agent("orphan", "done", { hostId: "gamma", parentAgentId: "parent" })),
    boardCard(agent("self", "done", { parentAgentId: "self" }))];
  const grouped = groupSubagents(list);
  assert.deepEqual(grouped.children.get("alpha:parent")?.map(({ agent }) => agent.id), ["done", "failed", "needs_input", "running", "unread"]);
  assert.equal(grouped.children.has("beta:parent"), false);
  assert.equal(grouped.parents.has("gamma:orphan"), false);
  assert.equal(grouped.parents.has("alpha:self"), false);
  const nested = board(list, {}, "recent", true);
  assert.deepEqual(names(nested), ["needs_input", "running", "failed", "parent", "self", "parent", "orphan"]);
  assert.equal(nested.matching, list.length);
  assert.equal(nested.hidden, 0, "nesting is not a filter");
  assert.deepEqual(names(board(list, { query: "grandchild" }, "recent", true)), ["grandchild"]);
  const cyclic = [boardCard(agent("a", "done", { parentAgentId: "b" })), boardCard(agent("b", "done", { parentAgentId: "a" }))];
  assert.deepEqual(names(board(cyclic, {}, "recent", true)), ["a", "b"]);
});

test("context tone thresholds, ratio and missing values", () => {
  for (const [used, tone] of [[69, "normal"], [70, "warning"], [90, "warning"], [91, "danger"], [105, "danger"]] as const) {
    assert.deepEqual(contextUsage({ contextUsed: used, contextMax: 100 }), { used, max: 100, ratio: used / 100, tone, percent: used });
  }
  for (const [used, max] of [[0, 100], [2, 0], [undefined, 100], [3, null], [-1, 100], [1, Infinity]]) {
    assert.equal(contextUsage({ contextUsed: used, contextMax: max }), null);
  }
});

test("conversation pages merge by sequence, keeping the latest text and distinct last prompt", () => {
  const rows = [["assistant_message", "Earlier"], ["user_message", "First"], ["user_message", "Second"], ["assistant_message", "Latest"],
    ["assistant_message", "  "], ["tool_call", "Do not show"]].map(([type, text], i) => ({ seqStart: i, seqEnd: i, timestamp: "", provider: "codex", item: { type, text } }));
  const snapshot: TimelineSnapshot = { type: "reset", epoch: "e", rows, hasOlder: true, startCursor: null };
  const latest = conversationSnippet(snapshot);
  assert.deepEqual([latest.prompt, latest.last, latest.reply, latest.hasOlder], ["First", "Second", "Latest", true]);
  assert.deepEqual(latest.messages.map(m => m.seq), [0, 1, 2, 3]);
  const combined = conversationSnippet({ ...snapshot, hasOlder: false, rows: [
    { ...rows[1], seqStart: -1, item: { type: "user_message", text: "Second" } }, rows[0],
  ] }, latest);
  assert.deepEqual(combined.messages.map(m => m.seq), [-1, 0, 1, 2, 3]);
  assert.equal(combined.last, undefined);
  assert.equal(combined.hasOlder, false);
});

test("archives use board filters independently of the done window", () => {
  const archived = { id: "old", workspaceId: "w", hostId: "h", project: "Project", provider: "codex",
    name: "History", branch: null, archivedAt: "2020-01-01" };
  const card = { ...boardCard(archivedAgent(archived)), archived };
  const match = (filters: Partial<BoardFilters>) => deriveBoard([card], { ...defaultBoardFilters(), doneWindow: "24h", ...filters },
    "recent", false, NOW, new Map(), true).lanes.at(-1)!.cards.length;
  assert.equal(match({ query: "hist", hostId: "h", project: "Project", provider: "codex" }), 1);
  for (const key of ["hostId", "project", "provider", "query"]) assert.equal(match({ [key]: "missing" }), 0);
});

test("sidebar counts active children and horizontal navigation skips empty and collapsed lanes", () => {
  const agents = [agent("a", "needs_input"), agent("b", "waiting"), agent("c", "failed"), agent("d", "unread"),
    agent("e", "running", { parentAgentId: "b" })];
  assert.deepEqual(boardCounts(agents), { needs_input: 1, running: 2, review: 2 });
  assert.deepEqual(navigable(board(agents.map(a => boardCard(a))).lanes, new Set(["running"])).map(l => l.lane), ["needs_input", "review"]);
});

test("urgent and orphan subagents count, settled children with local or remote parents do not", () => {
  const child = (state: AgentState, parentAgentId = "parent") => agent(state, state, { parentAgentId });
  const agents = [agent("parent"), child("needs_input"), child("waiting"), child("failed"), child("running"),
    child("unread"), agent("orphan", "unread", { parentAgentId: "missing" }),
    agent("remote", "unread", { hostId: "beta", parentServerId: "server", parentAgentId: "parent" })];
  const directory = new Map(agents.map(a => [a.key, a]));
  assert.deepEqual(boardCounts(agents, new Map([["server", "alpha"]]), key => directory.get(key)),
    { needs_input: 1, running: 2, review: 2 });
  assert.equal(boardCounts(agents).review, 3);
});

test("invalid archive dates have a finite sort key", () => {
  const a = archivedAgent({ id: "old", workspaceId: "w", hostId: "h", project: "P", provider: "codex",
    name: "History", branch: null, archivedAt: "invalid" });
  assert.equal(a.activityAt, 0);
});

test("board literal matching, settings validation and token proportions", () => {
  assert.deepEqual(highlightParts("<img>[A].*[a].*", "[a].*"), ["<img>", "[A].*", "", "[a].*", ""]);
  assert.deepEqual(highlightParts("safe", " "), ["safe"]);
  assert.equal(preset(densities, "bad"), "Standard");
  assert.equal(preset(widths, null), "Default");
  assert.equal(preset(widths, "Wide"), "Wide");
  assert.deepEqual(tokenBreakdown([{ label: "Input tokens", value: "1.5k" }, { label: "Cache read", value: "300" }, { label: "Output", value: "200" }]).map(t => t.percent), [75, 15, 10]);
  assert.deepEqual(tokenBreakdown([{ label: "Cost", value: "$1" }]), []);
});

const summarizedAgent = (extra = {}, host = "h") => summarize(host, {
  id: "a", status: "idle", cwd: "/repo", provider: "codex", updatedAt: "2026-12-10", ...extra,
} as never);

test("Waiting is busy on the board, not a running turn or a request for input", () => {
  const waiting = summarizedAgent({ waitingOn: 2 });
  assert.equal(waiting.state, "waiting");
  assert.equal(waiting.turnActive, false);
  assert.equal(waiting.waitingOn, 2);
  assert.equal(summarizedAgent({ backgroundWork: { count: 1 } }).state, "waiting");
  assert.equal(summarizedAgent({ backgroundWork: { count: 1, runningCount: 0 } }).state, "done");
  assert.equal(summarizedAgent({ waitingOn: 0, backgroundWork: { count: 3 } }).state, "done");
  assert.equal(summarizedAgent({ waitingOn: 1, status: "running" }).state, "running");
  assert.equal(summarizedAgent({ waitingOn: 1, pendingPermissions: [{}] }).state, "needs_input");
  assert.equal(deriveWorkspaceAgentState([waiting, summarizedAgent({ id: "b", requiresAttention: true })]), "waiting");
  const store = new DirectoryStore<AgentSummary>();
  store.apply({ type: "snapshot", generation: "g", seq: 1, agents: [waiting] });
  assert.equal(store.allLaneSize("running"), 1);
  assert.equal(store.waiting, 0);
  store.apply({ type: "changes", generation: "g", seq: 2, changes: [{ key: waiting.key, value: summarizedAgent() }] });
  assert.equal(store.allLaneSize("running"), 0);
  assert.equal(store.allLaneSize("done"), 1);
});

test("explicit parent server wins over a matching agent id on the child's host", () => {
  const child = summarizedAgent({ id: "child", labels: { "paseo.parent-agent-id": "a", "paseo.parent-server-id": "srv" } });
  const cards = [summarizedAgent(), summarizedAgent({}, "remote"), child].map(a => boardCard(a));
  assert.equal(groupSubagents(cards).parents.size, 0);
  assert.equal(groupSubagents(cards, new Map([["srv", "remote"]])).parents.get(child.key), "remote:a");
  const ws = summarizeWorkspace("h", { id: "w", status: "waiting", projectRootPath: "/r", githubRuntime: {
    pullRequest: { number: 17, state: "open", checksStatus: "success", url: "private" },
  } } as never, 0);
  assert.equal(ws.state, "waiting");
  assert.deepEqual(ws.pullRequest, { number: 17, state: "open", checksStatus: "success" });
});
