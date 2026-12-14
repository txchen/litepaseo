import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseHostTarget } from "@getpaseo/protocol/host-target";
import { createApp } from "../src/server/app.ts";
import { withHostPassword } from "../src/server/directory-routes.ts";
import { deriveWorkspaceAgentState, summarize, summarizeWorkspace } from "../src/server/host-directory.ts";
import { Hosts } from "../src/server/hosts.ts";
import { Store } from "../src/server/store.ts";
import { DirectoryStore } from "../src/web/directory-store.ts";
import { boardCard, groupSubagents } from "../src/web/agent-board.ts";
import type { AgentSummary } from "../src/shared/wire.ts";

const agent = (extra = {}, host = "h") => summarize(host, {
  id: "a", status: "idle", cwd: "/repo", provider: "codex", updatedAt: "2026-12-10", ...extra,
} as never);

test("Waiting is busy on the board, not a running turn or a request for input", () => {
  const waiting = agent({ waitingOn: 2 });
  assert.equal(waiting.state, "waiting");
  assert.equal(waiting.turnActive, false);
  assert.equal(waiting.waitingOn, 2);
  assert.equal(agent({ backgroundWork: { count: 1 } }).state, "waiting");
  assert.equal(agent({ backgroundWork: { count: 1, runningCount: 0 } }).state, "done");
  assert.equal(agent({ waitingOn: 0, backgroundWork: { count: 3 } }).state, "done");
  assert.equal(agent({ waitingOn: 1, status: "running" }).state, "running");
  assert.equal(agent({ waitingOn: 1, pendingPermissions: [{}] }).state, "needs_input");
  assert.equal(deriveWorkspaceAgentState([waiting, agent({ id: "b", requiresAttention: true })]), "waiting");
  const store = new DirectoryStore<AgentSummary>();
  store.apply({ type: "snapshot", generation: "g", seq: 1, agents: [waiting] });
  assert.equal(store.allLaneSize("running"), 1);
  assert.equal(store.waiting, 0);
  store.apply({ type: "changes", generation: "g", seq: 2, changes: [{ key: waiting.key, value: agent() }] });
  assert.equal(store.allLaneSize("running"), 0);
  assert.equal(store.allLaneSize("done"), 1);
});

test("explicit parent server wins over a matching agent id on the child's host", () => {
  const child = agent({ id: "child", labels: { "paseo.parent-agent-id": "a", "paseo.parent-server-id": "srv" } });
  const cards = [agent(), agent({}, "remote"), child].map(a => boardCard(a));
  assert.equal(groupSubagents(cards).parents.size, 0);
  assert.equal(groupSubagents(cards, new Map([["srv", "remote"]])).parents.get(child.key), "remote:a");
  const ws = summarizeWorkspace("h", { id: "w", status: "waiting", projectRootPath: "/r", githubRuntime: {
    pullRequest: { number: 17, state: "open", checksStatus: "success", url: "private" },
  } } as never, 0);
  assert.equal(ws.state, "waiting");
  assert.deepEqual(ws.pullRequest, { number: 17, state: "open", checksStatus: "success" });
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

test("native archive/search, server-owned resume handles and tool policies are capability gated", async () => {
  const dir = mkdtempSync(join(tmpdir(), "lite-021-"));
  const store = new Store(dir), hosts = new Hosts();
  const host = store.addHost("Test", "6767");
  const features: Record<string, boolean> = {};
  const persistence = { provider: "codex", sessionId: "never-send-to-browser" };
  const archived = { id: "a", workspaceId: "w", title: "Old", archivedAt: "2026-01-01", provider: "codex", persistence };
  let resumed = 0, created: unknown;
  const driver = {
    getConnectionState: () => ({ status: "connected" }), subscribeConnectionStatus: () => () => {},
    getLastServerInfoMessage: () => ({ features, serverId: "s1" }),
    observeAgents: () => ({ subscribe: () => () => {}, release: async () => {} }), close: async () => {},
    listArchivedWorkspaces: async ({ query }: { query: string }) => {
      assert.equal(query, "feature");
      return { workspaces: [{ workspaceId: "ws", name: "Empty", projectName: "P", branch: "feature", agents: [], archivedAt: "2026-01-01" }] };
    },
    fetchAgentHistory: async ({ filter, page }: { filter: unknown; page?: { cursor?: string } }) => {
      assert.deepEqual(filter, { workspaceId: "w", archivedOnly: true, excludeSubagents: true });
      if (page?.cursor === "c2") return { entries: [{ agent: { ...archived, id: "a2" } }], pageInfo: { hasMore: false, nextCursor: null } };
      return { entries: [{ agent: archived }, { agent: { ...archived, workspaceId: "other" } }], pageInfo: { hasMore: true, nextCursor: "c2" } };
    },
    fetchAgent: async () => ({ agent: archived }),
    resumeAgent: async (handle: unknown) => { assert.deepEqual(handle, persistence); resumed++; return { id: "a" }; },
    createAgent: async (options: any) => { created = options.toolPolicy; return { id: "b" }; },
  };
  hosts.attach(host.id, driver as never, { dispose: async () => {}, agents: { create: async (o: any) => driver.createAgent(o.config) } } as never);
  const app = createApp(store, hosts, "secret-token-1234567890", dir);
  const request = (path: string, data?: unknown) => app.request(`/api/hosts/${host.id}${path}`, {
    headers: { authorization: "Bearer secret-token-1234567890", "content-type": "application/json" },
    method: data ? "POST" : "GET", body: JSON.stringify(data),
  });
  const toolPolicy = { preapproved: [{ kind: "tool", name: "Read" }, { kind: "mcp", server: "docs", tool: "find" }], unmatched: "deny" };
  const input = { idempotencyKey: crypto.randomUUID(), provider: "codex", cwd: "/repo", model: "default", toolPolicy };
  try {
    assert.equal((await request("/agents", input)).status, 409);
    assert.equal((await request("/workspaces/w/archived-agents")).status, 409);
    Object.assign(features, { workspaceArchiveList: true, archivedAgentsFilter: true, toolPolicyEvaluation: true });
    const workspaces = await (await request("/archived-workspaces?q=feature")).json();
    assert.equal(workspaces[0].workspaceId, "ws");
    const agents = await (await request("/workspaces/w/archived-agents")).json();
    assert.equal(agents.length, 1);
    assert.equal(JSON.stringify(agents).includes(persistence.sessionId), false);
    const paged1 = await (await request("/workspaces/w/archived-agents?paged=1")).json();
    assert.equal(paged1.items.length, 1);
    assert.equal(paged1.nextCursor, "c2");
    const paged2 = await (await request("/workspaces/w/archived-agents?paged=1&cursor=c2")).json();
    assert.equal(paged2.items[0].id, "a2");
    assert.equal(paged2.nextCursor, null);
    assert.equal((await request("/workspaces/other/archived-agents/a/restore", {})).status, 409);
    assert.equal((await request("/workspaces/w/archived-agents/a/restore", { handle: "fake" })).status, 200);
    assert.equal(resumed, 1);
    for (const workspaceId of [undefined, "w"]) {
      created = null;
      assert.equal((await request("/agents", { ...input, workspaceId })).status, 201);
      assert.deepEqual(created, toolPolicy);
    }
  } finally {
    await hosts.close(); store.close(); rmSync(dir, { recursive: true, force: true });
  }
});
