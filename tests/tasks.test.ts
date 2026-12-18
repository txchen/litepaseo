import assert from "node:assert/strict";
import { test } from "node:test";
import type { AgentState, AgentSummary, BoardCard, BotDispatch, BotThread, WorkspaceSummary } from "../src/shared/wire.ts";
import { deriveWorkspaceAgentState, summarize, summarizeWorkspace } from "../src/server/host-directory.ts";
import { boardCounts } from "../src/web/board-counts.ts";
import { DirectoryStore } from "../src/web/directory-store.ts";
import {
  agentLiveStatus,
  botThreadLiveStatus,
  cardExcerpt,
  filterCards,
  formatLiveStatus,
  moveCard,
  shiftCardInColumn,
} from "../src/web/tasks.ts";

const NOW = 1_770_000_000_000;

function agent(id: string, state: AgentState = "done", patch: Partial<AgentSummary> = {}): AgentSummary {
  const hostId = patch.hostId ?? "alpha";
  return {
    key: `${hostId}:${id}`,
    id,
    hostId,
    state,
    workspaceId: "workspace",
    title: id,
    status: state === "running" ? "running" : "idle",
    provider: "codex",
    cwd: "/code",
    project: "Fallback",
    projectKey: null,
    activityAt: NOW,
    unread: state === "unread",
    attention: state === "needs_input",
    lastError: null,
    pendingPermissions: [],
    ...patch,
  };
}

function card(id: string, column: BoardCard["column"], patch: Partial<BoardCard> = {}): BoardCard {
  return { id, title: `Task ${id}`, column, hostId: null, agentId: null, ...patch };
}

test("moveCard moves cards across columns, reorders within a column, and ignores no-ops", () => {
  const list = [card("a", "Backlog"), card("b", "Todo"), card("c", "Todo"), card("d", "Doing")];

  // Move across columns before a specific card
  const movedBefore = moveCard(list, "a", "Todo", "c", 100);
  assert.ok(movedBefore);
  assert.deepEqual(
    movedBefore.filter((c) => c.column === "Todo").map((c) => c.id),
    ["b", "a", "c"],
  );
  assert.equal(movedBefore.find((c) => c.id === "a")?.updatedAt, 100);

  // Move across columns to end of target column (including empty Done)
  const movedEnd = moveCard(list, "b", "Done", null, 200);
  assert.ok(movedEnd);
  assert.equal(movedEnd.find((c) => c.id === "b")?.column, "Done");
  assert.equal(movedEnd.find((c) => c.id === "b")?.updatedAt, 200);

  // Reorder within same column
  const reordered = moveCard(list, "c", "Todo", "b", 300);
  assert.ok(reordered);
  assert.deepEqual(
    reordered.filter((c) => c.column === "Todo").map((c) => c.id),
    ["c", "b"],
  );

  // No-ops (including self-drop) return null
  assert.equal(moveCard(list, "b", "Todo", "b"), null);
  assert.equal(moveCard(list, "b", "Todo", "c"), null);
  assert.equal(moveCard(list, "c", "Todo", null), null);
  assert.equal(moveCard(list, "missing", "Todo", null), null);
});

test("shiftCardInColumn reorders adjacent cards and stops at column boundaries", () => {
  const list = [card("a", "Todo"), card("b", "Doing"), card("c", "Todo"), card("d", "Todo")];
  assert.equal(shiftCardInColumn(list, "a", -1), null);
  assert.equal(shiftCardInColumn(list, "d", 1), null);
  const movedDown = shiftCardInColumn(list, "a", 1);
  assert.ok(movedDown);
  assert.deepEqual(movedDown.filter((c) => c.column === "Todo").map((c) => c.id), ["c", "a", "d"]);
  const movedUp = shiftCardInColumn(movedDown, "d", -1);
  assert.ok(movedUp);
  assert.deepEqual(movedUp.filter((c) => c.column === "Todo").map((c) => c.id), ["c", "d", "a"]);
});

test("filterCards combines case-insensitive query across title/description/tags with tag filter", () => {
  const list = [
    card("1", "Backlog", { title: "Migrate API", description: "Check **auth** routes", tags: ["Backend", "Urgent"] }),
    card("2", "Todo", { title: "Polish UI", description: "Drag cards", tags: ["Frontend"] }),
    card("3", "Doing", { title: "Write docs", tags: ["Docs", "Backend"] }),
  ];
  assert.deepEqual(filterCards(list, "", "").map((c) => c.id), ["1", "2", "3"]);
  assert.deepEqual(filterCards(list, "AUTH", "").map((c) => c.id), ["1"]);
  assert.deepEqual(filterCards(list, "docs", "").map((c) => c.id), ["3"]);
  assert.deepEqual(filterCards(list, "", "backend").map((c) => c.id), ["1", "3"]);
  assert.deepEqual(filterCards(list, "migrate", "backend").map((c) => c.id), ["1"]);
  assert.deepEqual(filterCards(list, "polish", "backend").map((c) => c.id), []);
});

test("cardExcerpt strips code fences and markdown punctuation", () => {
  const c = card("1", "Todo", {
    description: "## Heading\n\nCheck **alpha** and `beta`.\n```ts\nconst x = 1;\n```\n- [ ] done",
  });
  assert.equal(cardExcerpt(c), "Heading Check alpha and beta . done");
  assert.equal(cardExcerpt(card("2", "Todo")), "");
});

test("agentLiveStatus derives tone, elapsed formatting, and workspace diff/PR", () => {
  const ws: WorkspaceSummary = {
    id: "workspace",
    key: "alpha:workspace",
    hostId: "alpha",
    name: "Feature",
    title: null,
    project: "App",
    projectKey: "app",
    projectId: "app",
    projectCustomName: null,
    projectIconRevision: null,
    rootPath: "/code",
    directory: "/code/feat",
    kind: "local_checkout",
    branch: "feat/tasks",
    pinnedAt: 0,
    activityAt: NOW,
    state: "running",
    attention: false,
    unread: false,
    diffStat: { additions: 12, deletions: 3 },
    pullRequest: { number: 42, state: "open" },
  };
  const running = agentLiveStatus(agent("r", "running", { turnStartedAt: NOW - 85_000 }), ws);
  assert.equal(running.tone, "running");
  assert.equal(formatLiveStatus(running, NOW), "Running · 1:25");
  assert.deepEqual(running.diffStat, { additions: 12, deletions: 3 });
  assert.equal(running.pullRequest?.number, 42);

  assert.equal(agentLiveStatus(agent("a", "needs_input")).tone, "attention");
  assert.equal(agentLiveStatus(agent("f", "failed")).tone, "error");
  assert.equal(agentLiveStatus(agent("w", "waiting", { waitingOn: 2 })).label, "Waiting · 2");
  assert.equal(agentLiveStatus(agent("u", "done", { unread: true })).tone, "unread");
  assert.equal(agentLiveStatus(agent("d", "done")).tone, "idle");
});

test("botThreadLiveStatus aggregates thread unread, agents, and waiting dispatches by priority", () => {
  const thread: BotThread = {
    workspaceId: "bot-ws",
    hostId: "alpha",
    title: "Release",
    pinned: false,
    createdAt: 1,
    updatedAt: 1,
    archivedAt: null,
    deletedAt: null,
    unread: true,
  };
  const dispatch = (id: string, state: BotDispatch["state"]): BotDispatch => ({
    id,
    botHostId: "alpha",
    botWorkspaceId: "bot-ws",
    botAgentId: "bot-a",
    targetHostId: "beta",
    targetWorkspaceId: `ws-${id}`,
    targetAgentId: `w-${id}`,
    targetProject: "App",
    hostLabel: "Beta",
    platform: "linux",
    title: "Worker",
    triggerMessageId: null,
    baselineActivityAt: 0,
    notifyOnFinish: true,
    outcome: "running",
    callbackStatus: "pending",
    createdAt: 1,
    settledAt: null,
    lastError: null,
    connected: true,
    state,
  });

  // Unread when idle
  assert.equal(botThreadLiveStatus("bot-ws", [], [], thread).tone, "unread");

  // Waiting on 2 dispatches
  const waiting = botThreadLiveStatus(
    "bot-ws",
    [agent("bot-a", "done", { workspaceId: "bot-ws" })],
    [dispatch("1", "running"), dispatch("2", "waiting")],
    thread,
  );
  assert.equal(waiting.tone, "waiting");
  assert.equal(waiting.label, "Waiting · 2");

  // Running bot agent wins over waiting dispatch
  const running = botThreadLiveStatus(
    "bot-ws",
    [agent("bot-a", "running", { workspaceId: "bot-ws", turnStartedAt: NOW - 30_000 })],
    [dispatch("1", "running")],
    thread,
  );
  assert.equal(running.tone, "running");
  assert.equal(formatLiveStatus(running, NOW), "Running · 0:30");

  // Needs input on a dispatched worker has highest priority
  const attention = botThreadLiveStatus(
    "bot-ws",
    [agent("bot-a", "running", { workspaceId: "bot-ws" })],
    [dispatch("1", "needs_input")],
    thread,
  );
  assert.equal(attention.tone, "attention");
  assert.equal(attention.label, "Needs input");
});

test("sidebar counts active children and suppresses settled children with local or remote parents", () => {
  const child = (state: AgentState, parentAgentId = "parent") => agent(state, state, { parentAgentId });
  const agents = [
    agent("parent"),
    child("needs_input"),
    child("waiting"),
    child("failed"),
    child("running"),
    child("unread"),
    agent("orphan", "unread", { parentAgentId: "missing" }),
    agent("remote", "unread", { hostId: "beta", parentServerId: "server", parentAgentId: "parent" }),
  ];
  const directory = new Map(agents.map((a) => [a.key, a]));
  assert.deepEqual(
    boardCounts(agents, new Map([["server", "alpha"]]), (key) => directory.get(key)),
    { needs_input: 1, running: 2, review: 2 },
  );
  assert.equal(boardCounts(agents).review, 3);
});

const summarizedAgent = (extra = {}, host = "h") =>
  summarize(host, {
    id: "a",
    status: "idle",
    cwd: "/repo",
    provider: "codex",
    updatedAt: "2026-12-10",
    ...extra,
  } as never);

test("Waiting is busy in directory lanes, not a running turn or a request for input", () => {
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
  const ws = summarizeWorkspace(
    "h",
    {
      id: "w",
      status: "waiting",
      projectRootPath: "/r",
      githubRuntime: { pullRequest: { number: 17, state: "open", checksStatus: "success", url: "private" } },
    } as never,
    0,
  );
  assert.equal(ws.state, "waiting");
  assert.deepEqual(ws.pullRequest, { number: 17, state: "open", checksStatus: "success" });
});
