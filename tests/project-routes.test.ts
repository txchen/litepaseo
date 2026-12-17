import test from "node:test";
import assert from "node:assert/strict";
import { hostRouteFixture } from "./host-route-fixture.ts";

test("create-directory rejects traversal and returns the created path", async (t) => {
  const calls: { method: string; args: unknown }[] = [];
  const { app, host, headers } = hostRouteFixture(t, {
    createProjectDirectory: async (input: unknown) => {
      calls.push({ method: "createProjectDirectory", args: input });
      return { directoryPath: "/home/dev/code/fresh-app", project: { projectId: "p1" }, error: null, errorCode: null };
    },
  });
  const badDir = await app.request(`/api/hosts/${host.id}/projects/create-directory`, {
    method: "POST",
    headers,
    body: JSON.stringify({ parentPath: "/home/dev/code", name: "../escape" }),
  });
  assert.equal(badDir.status, 400);

  const okDir = await app.request(`/api/hosts/${host.id}/projects/create-directory`, {
    method: "POST",
    headers,
    body: JSON.stringify({ parentPath: "/home/dev/code", name: "fresh-app" }),
  });
  assert.equal(okDir.status, 200);
  assert.equal(((await okDir.json()) as any).path, "/home/dev/code/fresh-app");
});

test("archived workspaces paginate past active agents", async (t) => {
  let historyCalls = 0;
  const { app, host, headers } = hostRouteFixture(t, {
    fetchAgentHistory: async (opts: { page?: { cursor?: string } }) => {
      historyCalls++;
      if (!opts.page?.cursor) {
        return {
          entries: [
            { agent: { id: "active-1", cwd: "/repo", provider: "codex", status: "idle", archivedAt: null } },
          ],
          pageInfo: { hasMore: true, nextCursor: "page-2" },
        };
      }
      return {
        entries: [
          {
            agent: {
              id: "arch-1",
              workspaceId: "ws-arch-1",
              title: "Archived work",
              cwd: "/repo",
              provider: "codex",
              status: "idle",
              archivedAt: "2026-11-20T00:00:00.000Z",
            },
            project: { projectName: "repo" },
          },
        ],
        pageInfo: { hasMore: false, nextCursor: null },
      };
    },
  });
  const archRes = await app.request(`/api/hosts/${host.id}/archived-workspaces`, { headers });
  assert.equal(archRes.status, 200);
  const archived = await archRes.json();
  assert.equal(historyCalls, 2);
  assert.equal(archived.length, 1);
  assert.equal(archived[0].id, "arch-1");
});

test("native archive/search, server-owned resume handles and tool policies are capability gated", async (t) => {
  const features: Record<string, boolean> = {};
  const persistence = { provider: "codex", sessionId: "never-send-to-browser" };
  const archived = { id: "a", workspaceId: "w", title: "Old", archivedAt: "2026-01-01", provider: "codex", persistence };
  let resumed = 0, created: unknown;
  const driver = {
    getLastServerInfoMessage: () => ({ features, serverId: "s1" }),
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
  const { request } = hostRouteFixture(t, driver, { agents: { create: async (o: any) => driver.createAgent(o.config) } });
  const toolPolicy = { preapproved: [{ kind: "tool", name: "Read" }, { kind: "mcp", server: "docs", tool: "find" }], unmatched: "deny" };
  const input = { idempotencyKey: crypto.randomUUID(), provider: "codex", cwd: "/repo", model: "default", toolPolicy };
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
});
