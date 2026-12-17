import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deriveWorkspaceAgentState, summarizeWorkspace, HostWorkspaces, type DirectoryDriver, type WorkspaceDescriptor } from "../src/server/host-directory.ts";
import { VersionedCollection } from "../src/server/versioned-collection.ts";
import { Store } from "../src/server/store.ts";
import { Hosts } from "../src/server/hosts.ts";
import { createApp } from "../src/server/app.ts";
import { DirectoryStore, comparePinnedFirst } from "../src/web/directory-store.ts";
import type { AgentSummary, EmptyProjectSummary, WorkspaceSummary } from "../src/shared/wire.ts";
import { hostRouteFixture } from "./host-route-fixture.ts";

const t = (s: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, s)).toISOString();
const ws = (id: string, extra: Partial<WorkspaceDescriptor> = {}): WorkspaceDescriptor => ({
  id,
  projectId: "p1",
  projectDisplayName: "litepaseo",
  projectRootPath: "/code/litepaseo",
  workspaceDirectory: "/code/litepaseo",
  workspaceKind: "local_checkout",
  name: "main",
  title: null,
  pinnedAt: null,
  status: "done",
  statusEnteredAt: t(1),
  activityAt: t(1),
  gitRuntime: { currentBranch: "main" },
  ...extra,
});

function mirror() {
  let observer: any;
  const requests: Record<string, unknown>[] = [];
  const driver: DirectoryDriver = {
    getConnectionState: () => ({ status: "connected" }),
    subscribeConnectionStatus: () => () => {},
    getLastServerInfoMessage: () => ({ features: { directorySync: true } }),
    observeAgents: () => {
      throw new Error("not used");
    },
    fetchAgents: async () => {
      throw new Error("not used");
    },
    observeWorkspaces: (options) => {
      requests.push(options);
      return { subscribe: (o) => ((observer = o), () => {}), release: async () => {} };
    },
    fetchWorkspaces: async () => ({ entries: [], pageInfo: { hasMore: false, nextCursor: null } }),
  };
  const collection = new VersionedCollection<WorkspaceSummary>();
  const workspaces = new HostWorkspaces("h", driver, collection, () => {});
  workspaces.start();
  return {
    collection,
    requests,
    snapshot: (entries: WorkspaceDescriptor[]) =>
      observer.snapshot({
        entries,
        pageInfo: { hasMore: false, nextCursor: null },
        sync: { generation: "g", headSeq: entries.length, mode: "snapshot", removals: [] },
      }),
    update: (payload: unknown) => observer.update({ type: "workspace_update", payload }),
  };
}

test("workspaces mirror the daemon's descriptors: name, pin, state, and turn-end recency", () => {
  const m = mirror();
  assert.deepEqual(m.requests[0], { sync: {} }, "workspaces sync without filters");
  m.snapshot([
    ws("w1", { name: "Fix login", title: "Fix login", pinnedAt: t(5) }),
    ws("w2", { status: "running", statusEnteredAt: t(20), activityAt: t(25) }),
    ws("w3", { background: true }),
    ws("w4", { archivingAt: t(9) }),
  ]);
  assert.deepEqual(m.collection.snapshot().map((w) => w.key).sort(), ["h:w1", "h:w2"], "background and archiving are hidden");
  const w1 = m.collection.get("h:w1")!;
  assert.deepEqual([w1.name, w1.title, w1.pinnedAt, w1.branch, w1.state], ["Fix login", "Fix login", Date.parse(t(5)), "main", "done"]);
  assert.equal(m.collection.get("h:w2")!.activityAt, Date.parse(t(20)), "a running thread sorts by when its turn started");

  // Running updates do not move it; the turn end does.
  const seq = m.collection.seq;
  m.update({ kind: "upsert", workspace: ws("w2", { status: "running", statusEnteredAt: t(20), activityAt: t(40) }), generation: "g", seq: 5 });
  assert.equal(m.collection.seq, seq, "mid-turn activity is not published");
  m.update({ kind: "upsert", workspace: ws("w2", { status: "attention", statusEnteredAt: t(60), activityAt: t(60) }), generation: "g", seq: 6 });
  const w2 = m.collection.get("h:w2")!;
  assert.deepEqual([w2.state, w2.unread, w2.attention, w2.activityAt], ["unread", true, false, Date.parse(t(60))]);
  m.update({ kind: "upsert", workspace: ws("w2", { status: "needs_input", statusEnteredAt: t(61), activityAt: t(61) }), generation: "g", seq: 7 });
  assert.equal(m.collection.get("h:w2")!.attention, true);
  m.update({ kind: "remove", id: "w1", generation: "g", seq: 8 });
  assert.equal(m.collection.get("h:w1"), undefined);
});

test("sidebar order: pinned threads lead their project, which still sorts by real recency", () => {
  const store = new DirectoryStore<WorkspaceSummary>({ compare: comparePinnedFirst });
  const item = (id: string, project: string, activityAt: number, pinnedAt = 0) =>
    ({ key: "h:" + id, hostId: "h", id, name: id, title: null, project, projectKey: project, rootPath: "/", directory: "/", kind: "x", branch: null, pinnedAt, activityAt, state: "done", attention: false, unread: false }) as WorkspaceSummary;
  store.applyCollection({
    type: "snapshot",
    generation: "g",
    seq: 1,
    items: [item("old-pinned", "a", 1, 100), item("new", "a", 50), item("mid", "a", 30), item("b1", "b", 40), item("pinned-2", "a", 2, 200)],
  });
  const rows = store.groupedRows(0, 10_000).map((r) => (r.kind === "group" ? `[${r.group.name}]` : r.item.id));
  assert.deepEqual(rows, ["[a]", "old-pinned", "pinned-2", "new", "mid", "[b]", "b1"], "project a ranks by its newest thread (50), not by its pinned one");
});

test("agents are indexed by thread: a thread opens its most recent agent", () => {
  const agents = new DirectoryStore<AgentSummary>({ indexBy: (a) => (a.workspaceId ? `${a.hostId}:${a.workspaceId}` : null) });
  const agent = (id: string, workspaceId: string | null, activityAt: number) =>
    ({ key: "h:" + id, hostId: "h", id, workspaceId, title: id, status: "idle", provider: "codex", cwd: "/", project: "p", projectKey: null, activityAt, attention: false, state: "done", unread: false, lastError: null, pendingPermissions: [] }) as AgentSummary;
  agents.apply({ type: "snapshot", generation: "g", seq: 1, agents: [agent("a1", "w1", 10), agent("a2", "w1", 30), agent("a3", "w2", 20), agent("a4", null, 5)] });
  assert.deepEqual(agents.indexed("h:w1", 5).map((a) => a.id), ["a2", "a1"]);
  agents.apply({ type: "changes", generation: "g", seq: 2, changes: [{ key: "h:a1", value: agent("a1", "w1", 99) }, { key: "h:a2", value: null }] });
  assert.deepEqual(agents.indexed("h:w1", 5).map((a) => a.id), ["a1"]);
  assert.equal(agents.indexedSize("h:w2"), 1);
  assert.deepEqual(agents.indexed("h:none"), []);
});

test("agents are also indexed by the agent that delegated them", () => {
  const agents = new DirectoryStore<AgentSummary>({
    indexBy: (a) => [a.workspaceId ? `${a.hostId}:${a.workspaceId}` : null, a.parentAgentId ? `parent:${a.hostId}:${a.parentAgentId}` : null],
  });
  const agent = (id: string, parentAgentId: string | undefined, activityAt: number) =>
    ({ key: "h:" + id, hostId: "h", id, workspaceId: "w1", title: id, status: "idle", provider: "codex", cwd: "/", project: "p", projectKey: null, activityAt, attention: false, state: "done", unread: false, lastError: null, pendingPermissions: [], ...(parentAgentId ? { parentAgentId } : {}) }) as AgentSummary;
  agents.apply({ type: "snapshot", generation: "g", seq: 1, agents: [agent("root", undefined, 10), agent("c1", "root", 20), agent("c2", "root", 30)] });
  assert.deepEqual(agents.indexed("parent:h:root", 5).map((a) => a.id), ["c2", "c1"]);
  assert.deepEqual(agents.indexed("h:w1", 5).map((a) => a.id), ["c2", "c1", "root"]);
  agents.apply({ type: "changes", generation: "g", seq: 2, changes: [{ key: "h:c2", value: null }, { key: "h:c1", value: agent("c1", undefined, 40) }] });
  assert.deepEqual(agents.indexed("parent:h:root", 5), []);
  assert.equal(agents.indexedSize("h:w1"), 2);
});

test("thread actions reach the daemon's workspace operations on the right host", async () => {
  const directory = mkdtempSync(join(tmpdir(), "litepaseo-ws-"));
  const store = new Store(directory);
  const hosts = new Hosts();
  const calls: unknown[][] = [];
  hosts.attach(
    "mac",
    {
      getConnectionState: () => ({ status: "connected" }),
      subscribeConnectionStatus: () => () => {},
      getLastServerInfoMessage: () => ({ features: { directorySync: true } }),
      observeAgents: () => ({ subscribe: () => () => {}, release: async () => {} }),
      setWorkspaceTitle: async (...args: unknown[]) => void calls.push(["title", ...args]),
      updateAgent: async (...args: unknown[]) => void calls.push(["updateAgent", ...args]),
      setWorkspacePinned: async (...args: unknown[]) => void calls.push(["pin", ...args]),
      markWorkspaceUnread: async (...args: unknown[]) => void calls.push(["unread", ...args]),
      clearWorkspaceAttention: async (...args: unknown[]) => void calls.push(["read", ...args]),
      archiveWorkspace: async (...args: unknown[]) => void calls.push(["archive", ...args]),
      close: async () => {},
    } as never,
    { dispose: async () => {} } as never,
  );
  const app = createApp(store, hosts, "t", directory, { pushSender: { send: async () => {} } });
  const post = (path: string, body: unknown = {}) =>
    app.request("/api/hosts/mac/workspaces/w1" + path, {
      method: "POST",
      headers: { authorization: "Bearer t", "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  try {
    for (const [path, body] of [
      ["/title", { title: "  Ship it  " }],
      ["/title", { title: null }],
      ["/title", { title: "" }],
      ["/pin", { pinned: true }],
      ["/unread", {}],
      ["/read", {}],
      ["/archive", {}],
    ] as const)
      assert.equal((await post(path, body)).status, 200, path);
    assert.deepEqual(calls, [
      ["title", "w1", "Ship it"],
      ["title", "w1", null],
      ["title", "w1", null],
      ["pin", "w1", true],
      ["unread", "w1"],
      ["read", "w1"],
      ["archive", "w1", undefined, undefined],
    ]);
    assert.equal((await post("/pin", { pinned: "yes" })).status, 400);
    const renameAgent = (body: unknown) =>
      app.request("/api/hosts/mac/agents/a1/title", {
        method: "POST",
        headers: { authorization: "Bearer t", "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    assert.equal((await renameAgent({ title: "  Debug tests  " })).status, 200);
    assert.deepEqual(calls.at(-1), ["updateAgent", "a1", { name: "Debug tests" }]);
    assert.equal((await renameAgent({ title: "   " })).status, 400);
    assert.equal((await app.request("/api/hosts/nope/workspaces/w1/read", { method: "POST", headers: { authorization: "Bearer t" } })).status, 404);
  } finally {
    await hosts.close();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("project actions: removal and paseo.json edits reach the daemon, errors stay readable", async () => {
  const directory = mkdtempSync(join(tmpdir(), "litepaseo-proj-"));
  const store = new Store(directory);
  const hosts = new Hosts();
  const calls: unknown[][] = [];
  const revision = { mtimeMs: 1, size: 10 };
  let writeError: string | null = null;
  hosts.attach(
    "mac",
    {
      getConnectionState: () => ({ status: "connected" }),
      subscribeConnectionStatus: () => () => {},
      getLastServerInfoMessage: () => ({ features: { directorySync: true } }),
      observeAgents: () => ({ subscribe: () => () => {}, release: async () => {} }),
      removeProject: async (id: string) => (calls.push(["remove", id]), { removedWorkspaceIds: ["w1"] }),
      readProjectConfig: async (root: string) =>
        root === "/gone"
          ? { requestId: "r", repoRoot: root, ok: false, error: { code: "project_not_found" } }
          : { requestId: "r", repoRoot: root, ok: true, config: { worktree: { setup: "npm ci" } }, revision },
      writeProjectConfig: async (input: unknown) => {
        calls.push(["write", input]);
        if (writeError) return { requestId: "r", repoRoot: "/code/app", ok: false, error: { code: writeError, currentRevision: null } };
        return { requestId: "r", repoRoot: "/code/app", ok: true, config: (input as { config: unknown }).config, revision: { mtimeMs: 2, size: 12 }, hasUncommittedWorktreeSetupChanges: true };
      },
      close: async () => {},
    } as never,
    { dispose: async () => {} } as never,
  );
  const app = createApp(store, hosts, "t", directory, { pushSender: { send: async () => {} } });
  const call = (path: string, method = "GET", body?: unknown) =>
    app.request("/api/hosts/mac" + path, {
      method,
      headers: { authorization: "Bearer t", "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  try {
    const removed = await call("/projects/p1", "DELETE");
    assert.equal(removed.status, 200);
    assert.deepEqual(await removed.json(), { ok: true, removedWorkspaceIds: ["w1"] });

    const read = await call("/project-config?root=" + encodeURIComponent("/code/app"));
    assert.deepEqual(await read.json(), { rootPath: "/code/app", config: { worktree: { setup: "npm ci" } }, revision });
    assert.equal((await call("/project-config?root=%2Fgone")).status, 404);

    const config = { worktree: { setup: ["npm ci"] } };
    const written = await call("/project-config", "PUT", { root: "/code/app", config, revision });
    assert.deepEqual(await written.json(), { rootPath: "/code/app", config, revision: { mtimeMs: 2, size: 12 }, uncommittedSetup: true });
    writeError = "stale_project_config";
    const stale = await call("/project-config", "PUT", { root: "/code/app", config, revision });
    assert.equal(stale.status, 409);
    assert.deepEqual(await stale.json(), { error: "Config changed on disk. Reload to fetch the latest paseo.json before saving.", code: "stale_project_config" });
    assert.equal((await call("/project-config", "PUT", { root: "/code/app", config: [1], revision })).status, 400);
    assert.deepEqual(calls.slice(0, 2), [
      ["remove", "p1"],
      ["write", { repoRoot: "/code/app", config, expectedRevision: revision }],
    ]);
  } finally {
    await hosts.close();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("project edit: rename and icon go to the daemon in Paseo's order; failures name their field", async () => {
  const directory = mkdtempSync(join(tmpdir(), "litepaseo-edit-"));
  const store = new Store(directory);
  const hosts = new Hosts();
  const calls: unknown[][] = [];
  let customIcons = true;
  let renameError = false;
  hosts.attach(
    "mac",
    {
      getConnectionState: () => ({ status: "connected" }),
      subscribeConnectionStatus: () => () => {},
      getLastServerInfoMessage: () => ({ features: { directorySync: true, projectCustomIcon: customIcons } }),
      observeAgents: () => ({ subscribe: () => () => {}, release: async () => {} }),
      renameProject: async (id: string, name: string | null) => {
        calls.push(["rename", id, name]);
        if (renameError) throw new Error("Project not found");
        return { customName: name };
      },
      setProjectIcon: async (id: string, source: unknown) => void calls.push(["icon", id, source]),
      getProjectIcon: async (id: string) => (calls.push(["get-icon", id]), { projectId: id, icon: { data: "iVBORw0KGgo=", mimeType: "image/png" }, error: null }),
      requestProjectIcon: async (cwd: string) => (calls.push(["cwd-icon", cwd]), { cwd, icon: null, error: null }),
      close: async () => {},
    } as never,
    { dispose: async () => {} } as never,
  );
  const app = createApp(store, hosts, "t", directory, { pushSender: { send: async () => {} } });
  const edit = (body: unknown) =>
    app.request("/api/hosts/mac/projects/p1/edit", {
      method: "POST",
      headers: { authorization: "Bearer t", "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  try {
    assert.equal((await edit({ rename: { customName: "  Shop  " }, icon: { type: "upload", data: "AAAA" } })).status, 200);
    assert.equal((await edit({ rename: { customName: "" }, icon: null })).status, 200);
    assert.equal((await edit({ rename: null, icon: { type: "automatic" } })).status, 200);
    assert.deepEqual(calls, [
      ["rename", "p1", "Shop"],
      ["icon", "p1", { type: "upload", data: "AAAA" }],
      ["rename", "p1", null],
      ["icon", "p1", { type: "automatic" }],
    ]);
    calls.length = 0;
    // An unreachable URL fails before anything is changed, under the icon field.
    const bad = await edit({ rename: { customName: "X" }, icon: { type: "url", url: "ftp://example.com/x.png" } });
    assert.equal(bad.status, 422);
    assert.deepEqual(await bad.json(), { error: "URL must use HTTP or HTTPS without credentials", scope: "icon" });
    renameError = true;
    assert.deepEqual(await (await edit({ rename: { customName: "X" }, icon: { type: "automatic" } })).json(), { error: "Project not found", scope: "name" });
    assert.deepEqual(calls, [["rename", "p1", "X"]], "a failed rename does not go on to the icon");

    // The effective icon (custom or automatic) comes by project when the daemon supports it.
    const icon = await app.request("/api/hosts/mac/project-icon?cwd=%2Fcode%2Fapp&project=p1&v=r1", { headers: { authorization: "Bearer t" } });
    assert.equal(icon.status, 200);
    assert.equal(icon.headers.get("content-type"), "image/png");
    customIcons = false;
    const old = await app.request("/api/hosts/mac/project-icon?cwd=%2Fcode%2Fapp&project=p1&v=r2", { headers: { authorization: "Bearer t" } });
    assert.equal(old.status, 204);
    assert.deepEqual(calls.slice(1), [["get-icon", "p1"], ["cwd-icon", "/code/app"]]);
    assert.equal((await edit({ rename: null, icon: { type: "automatic" } })).status, 409, "older daemons cannot store icons");
  } finally {
    await hosts.close();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("HostWorkspaces mirrors emptyProjects from snapshots, archive transitions, project updates, and disposes cleanly", () => {
  let observer: any;
  const driver: DirectoryDriver = {
    getConnectionState: () => ({ status: "connected" }),
    subscribeConnectionStatus: () => () => {},
    getLastServerInfoMessage: () => ({ features: { directorySync: true } }),
    observeAgents: () => { throw new Error("not used"); },
    fetchAgents: async () => { throw new Error("not used"); },
    observeWorkspaces: () => ({ subscribe: (o) => ((observer = o), () => {}), release: async () => {} }),
    fetchWorkspaces: async () => ({ entries: [], pageInfo: { hasMore: false, nextCursor: null } }),
  };
  const workspacesCol = new VersionedCollection<WorkspaceSummary>();
  const emptyCol = new VersionedCollection<EmptyProjectSummary>();
  const mirror = new HostWorkspaces("h", driver, workspacesCol, () => {}, emptyCol);
  mirror.start();

  // Initial snapshot with one active workspace (p1) and one empty project (p2).
  observer.snapshot({
    entries: [ws("w1", { projectId: "p1", projectDisplayName: "active-proj" })],
    emptyProjects: [
      { projectId: "p2", projectKey: "k2", projectDisplayName: "empty-proj", projectRootPath: "/code/empty", projectKind: "git" },
    ],
    pageInfo: { hasMore: false, nextCursor: null },
    sync: { generation: "g", headSeq: 1, mode: "snapshot", removals: [] },
  });
  assert.deepEqual(emptyCol.snapshot().map((p) => [p.key, p.name]), [["h:p2", "empty-proj"]]);

  // Archiving the last workspace of p1 surfaces p1 as an empty project.
  observer.update({
    type: "workspace_update",
    payload: {
      kind: "remove",
      id: "w1",
      emptyProject: { projectId: "p1", projectDisplayName: "active-proj", projectRootPath: "/code/active", projectKind: "git" },
      generation: "g",
      seq: 2,
    },
  });
  assert.deepEqual(emptyCol.snapshot().map((p) => p.projectId).sort(), ["p1", "p2"]);

  // Creating a workspace in p2 removes p2 from emptyProjects.
  observer.update({
    type: "workspace_update",
    payload: { kind: "upsert", workspace: ws("w2", { projectId: "p2", projectDisplayName: "empty-proj" }), generation: "g", seq: 3 },
  });
  assert.deepEqual(emptyCol.snapshot().map((p) => p.projectId), ["p1"]);

  // Renaming an empty project via project.update updates its name; removing it deletes it.
  mirror.onProjectUpdate({
    kind: "upsert",
    project: { projectId: "p1", projectDisplayName: "active-proj", projectCustomName: "Renamed", projectRootPath: "/code/active", projectKind: "git" },
  });
  assert.equal(emptyCol.get("h:p1")?.name, "Renamed");
  mirror.onProjectUpdate({ kind: "remove", projectId: "p1" });
  assert.equal(emptyCol.snapshot().length, 0);

  // Adding an empty project then disposing removes it cleanly.
  mirror.onProjectUpdate({
    kind: "upsert",
    project: { projectId: "p3", projectDisplayName: "fresh", projectRootPath: "/code/fresh", projectKind: "git" },
  });
  assert.equal(emptyCol.snapshot().length, 1);
  void mirror.dispose();
  assert.equal(emptyCol.snapshot().length, 0);
});

test("DirectoryStore renders empty projects, supports pinning, host/search filters, and workspace transitions", () => {
  const store = new DirectoryStore<WorkspaceSummary>({ compare: comparePinnedFirst });
  const wsItem = (id: string, project: string, projectId: string, activityAt: number, hostId = "h"): WorkspaceSummary => ({
    key: `${hostId}:${id}`, hostId, id, name: id, title: null, project, projectKey: projectId, projectId,
    projectCustomName: null, projectIconRevision: null, rootPath: "/" + project, directory: "/" + project,
    kind: "git", branch: "main", pinnedAt: 0, activityAt, state: "done", attention: false, unread: false,
  });
  const emptyProj = (projectId: string, name: string, hostId = "h"): EmptyProjectSummary => ({
    key: `${hostId}:${projectId}`, hostId, projectId, projectKey: projectId, name, customName: null, iconRevision: null, rootPath: "/" + name, kind: "git",
  });

  store.applyCollection({ type: "snapshot", generation: "g", seq: 1, items: [wsItem("w1", "Alpha", "p1", 100)] });
  store.applyEmptyProjects({ type: "snapshot", generation: "eg", seq: 1, items: [emptyProj("p2", "Beta"), emptyProj("p3", "Gamma", "h2")] });

  assert.equal(store.size, 1, "workspace count excludes empty projects");
  assert.equal(store.projectCount, 3, "project count includes empty projects");
  assert.deepEqual(
    store.groupedRows(0, 10_000).map((r) => (r.kind === "group" ? `[${r.group.name}]` : r.item.id)),
    ["[Alpha]", "w1", "[Beta]", "[Gamma]"],
  );

  // Pinning an empty project moves it to the top.
  store.setProjectPins({ [JSON.stringify(["h", "p2"])]: 1 });
  assert.deepEqual(
    store.groupedRows(0, 10_000).filter((r) => r.kind === "group").map((r) => r.group.name),
    ["Beta", "Alpha", "Gamma"],
  );

  // Host filter scopes empty projects too.
  store.setHost("h2");
  assert.deepEqual(
    store.groupedRows(0, 10_000).filter((r) => r.kind === "group").map((r) => r.group.name),
    ["Gamma"],
  );
  store.setHost(null);

  // Search filter matches empty projects when emptyPredicate is given.
  store.setFilter(
    (w) => w.project.toLowerCase().includes("bet"),
    (p) => p.name.toLowerCase().includes("bet"),
  );
  assert.deepEqual(
    store.groupedRows(0, 10_000).filter((r) => r.kind === "group").map((r) => r.group.name),
    ["Beta"],
  );
  store.setFilter(null);
});

test("deriveWorkspaceAgentState prioritizes root agents and only counts running same-workspace subagents", () => {
  const mk = (id: string, extra: Partial<AgentSummary> = {}): AgentSummary => ({
    key: `h:${id}`,
    hostId: "h",
    id,
    workspaceId: "w1",
    title: id,
    status: "idle",
    provider: "pi",
    cwd: "/code/litepaseo",
    project: "litepaseo",
    projectKey: "p1",
    activityAt: 1,
    attention: false,
    state: "done",
    unread: false,
    lastError: null,
    pendingPermissions: [],
    ...extra,
  });

  assert.equal(deriveWorkspaceAgentState([]), null);
  assert.equal(deriveWorkspaceAgentState([mk("root")]), null);
  assert.equal(deriveWorkspaceAgentState([mk("root", { state: "unread", unread: true })]), "unread");
  // Same-workspace subagent: running counts, finished unread does not.
  assert.equal(
    deriveWorkspaceAgentState([
      mk("root"),
      mk("child", { parentAgentId: "root", state: "unread", unread: true }),
    ]),
    null,
  );
  assert.equal(
    deriveWorkspaceAgentState([
      mk("root"),
      mk("child", { parentAgentId: "root", state: "running", turnActive: true }),
    ]),
    "running",
  );
  // Cross-host subagent whose parentAgentId collides with a local agent id is still a root locally.
  assert.equal(
    deriveWorkspaceAgentState(
      [
        mk("root"),
        mk("remote-child", { parentAgentId: "root", parentServerId: "srv-remote", state: "needs_input", attention: true }),
      ],
      "srv-local",
    ),
    "needs_input",
  );
  assert.equal(
    deriveWorkspaceAgentState(
      [
        mk("root"),
        mk("local-child", { parentAgentId: "root", parentServerId: "srv-local", state: "unread", unread: true }),
      ],
      "srv-local",
    ),
    null,
  );
  // Priority: needs_input > failed > running > unread.
  assert.equal(
    deriveWorkspaceAgentState([
      mk("a", { state: "unread", unread: true }),
      mk("b", { state: "running", turnActive: true }),
      mk("c", { state: "failed", unread: true }),
    ]),
    "failed",
  );
  assert.equal(
    deriveWorkspaceAgentState([
      mk("a", { state: "failed", unread: true }),
      mk("b", { state: "needs_input", attention: true }),
    ]),
    "needs_input",
  );
});

test("Hosts reconciles workspace effective state from its root agents when workspace.status lags as done", () => {
  let agentObserver: any;
  let wsObserver: any;
  const driver = {
    getConnectionState: () => ({ status: "connected" }),
    subscribeConnectionStatus: () => () => {},
    getLastServerInfoMessage: () => ({ features: { directorySync: true } }),
    observeAgents: () => ({ subscribe: (o: any) => ((agentObserver = o), () => {}), release: async () => {} }),
    fetchAgents: async () => ({ entries: [], pageInfo: { hasMore: false, nextCursor: null } }),
    observeWorkspaces: () => ({ subscribe: (o: any) => ((wsObserver = o), () => {}), release: async () => {} }),
    fetchWorkspaces: async () => ({ entries: [], pageInfo: { hasMore: false, nextCursor: null } }),
    close: async () => {},
  };
  const hosts = new Hosts();
  hosts.attach("h", driver as never, { dispose: async () => {} } as never);

  wsObserver.snapshot({
    entries: [ws("w1", { status: "done", statusEnteredAt: t(10), activityAt: t(10) })],
    pageInfo: { hasMore: false, nextCursor: null },
    sync: { generation: "wg", headSeq: 1, mode: "snapshot", removals: [] },
  });
  agentObserver.snapshot({
    entries: [
      {
        agent: {
          id: "a1",
          workspaceId: "w1",
          provider: "pi",
          cwd: "/code/litepaseo",
          status: "idle",
          requiresAttention: false,
          attentionReason: null,
          updatedAt: t(10),
          pendingPermissions: [],
        },
        syncSeq: 1,
      },
    ],
    pageInfo: { hasMore: false, nextCursor: null },
    sync: { generation: "ag", headSeq: 1, mode: "snapshot", removals: [] },
  });
  assert.equal(hosts.workspaces.get("h:w1")?.state, "done");
  assert.equal(hosts.workspaces.get("h:w1")?.unread, false);

  // Agent finishes with requiresAttention=true, even if workspace_update never arrives or stays "done".
  agentObserver.update({
    type: "agent_update",
    payload: {
      kind: "upsert",
      generation: "ag",
      seq: 2,
      agent: {
        id: "a1",
        workspaceId: "w1",
        provider: "pi",
        cwd: "/code/litepaseo",
        status: "idle",
        requiresAttention: true,
        attentionReason: "finished",
        updatedAt: t(20),
        pendingPermissions: [],
      },
    },
  });
  assert.equal(hosts.workspaces.get("h:w1")?.state, "unread");
  assert.equal(hosts.workspaces.get("h:w1")?.unread, true);

  // A subsequent workspace_update still reporting "done" keeps the agent-derived unread state.
  wsObserver.update({
    type: "workspace_update",
    payload: {
      kind: "upsert",
      generation: "wg",
      seq: 2,
      workspace: ws("w1", { status: "done", statusEnteredAt: t(21), activityAt: t(21) }),
    },
  });
  assert.equal(hosts.workspaces.get("h:w1")?.state, "unread");
  assert.equal(hosts.workspaces.get("h:w1")?.unread, true);

  // Clearing attention on the agent restores "done".
  agentObserver.update({
    type: "agent_update",
    payload: {
      kind: "upsert",
      generation: "ag",
      seq: 3,
      agent: {
        id: "a1",
        workspaceId: "w1",
        provider: "pi",
        cwd: "/code/litepaseo",
        status: "idle",
        requiresAttention: false,
        attentionReason: null,
        updatedAt: t(30),
        pendingPermissions: [],
      },
    },
  });
  assert.equal(hosts.workspaces.get("h:w1")?.state, "done");
  assert.equal(hosts.workspaces.get("h:w1")?.unread, false);

  // A stale workspace remove with an older seq must not mutate emptyProjects.
  wsObserver.update({
    type: "workspace_update",
    payload: {
      kind: "upsert",
      generation: "wg",
      seq: 10,
      workspace: ws("w1", { status: "done", statusEnteredAt: t(31), activityAt: t(31) }),
    },
  });
  wsObserver.update({
    type: "workspace_update",
    payload: {
      kind: "remove",
      generation: "wg",
      seq: 5,
      id: "w1",
      // An active project would mask an incorrectly accepted empty-project update.
      emptyProject: { projectId: "p2", projectDisplayName: "other", projectRootPath: "/code/other", projectKind: "git" },
    },
  });
  assert.ok(hosts.workspaces.get("h:w1"), "stale removal does not remove the newer workspace");
  assert.equal(hosts.emptyProjects.get("h:p2"), undefined, "stale removal does not insert an empty project");
});

test("fs/search propagates root directory failure without caching an empty result", async () => {
  const dir = mkdtempSync(join(tmpdir(), "lp-ws-search-"));
  const store = new Store(dir);
  const hosts = new Hosts();
  let failRoot = true;
  hosts.clients.set("h", {
    driver: {
      listDirectory: async (_cwd: string, sub: string) => {
        if (sub === "." && failRoot) throw new Error("root unreadable");
        if (sub === ".") return { entries: [{ name: "a.ts", path: "a.ts", kind: "file" }, { name: "bad", path: "bad", kind: "directory" }] };
        throw new Error("nested unreadable");
      },
    },
  } as never);
  const app = createApp(store, hosts, "tok", dir);
  const headers = { authorization: "Bearer tok" };
  try {
    const failed = await app.request("/api/hosts/h/fs/search?cwd=/repo&q=a", { headers });
    assert.equal(failed.status, 404);
    failRoot = false;
    const ok = await app.request("/api/hosts/h/fs/search?cwd=/repo&q=a", { headers });
    assert.equal(ok.status, 200);
    assert.deepEqual((await ok.json()).files, ["a.ts"]);
  } finally {
    app.dispose();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("summarizeWorkspace forwards labels and diffStat", () => {
  const summary = summarizeWorkspace(
    "h1",
    {
      id: "wks_1",
      projectId: "p1",
      projectDisplayName: "demo",
      projectRootPath: "/repo",
      workspaceKind: "checkout",
      name: "demo",
      status: "done",
      activityAt: "2026-11-23T12:00:00Z",
      labels: ["bug", "urgent"],
      diffStat: { additions: 42, deletions: 7 },
    },
    1000,
  );
  assert.deepEqual(summary.labels, ["bug", "urgent"]);
  assert.deepEqual(summary.diffStat, { additions: 42, deletions: 7 });
});

test("downloads include a UTF-8 filename and both read and download reject oversized files", async (t) => {
  const { app, host, headers } = hostRouteFixture(t, {
    readFile: async (_cwd: string, file: string) => {
      if (file === "huge.log") throw new Error("File is too large to display");
      return {
        path: "docs/报告.txt",
        kind: "text",
        mime: "text/plain",
        size: 5,
        modifiedAt: "2026-11-25T00:00:00.000Z",
        bytes: new TextEncoder().encode("hello"),
      };
    },
  });
  const dlRes = await app.request(`/api/hosts/${host.id}/fs/download?cwd=/repo&path=docs/报告.txt`, { headers });
  assert.equal(dlRes.status, 200);
  const disp = dlRes.headers.get("content-disposition") ?? "";
  assert.match(disp, /filename="[^"]*\.txt"/);
  assert.match(disp, /filename\*=UTF-8''%E6%8A%A5%E5%91%8A\.txt/);

  const bigRead = await app.request(`/api/hosts/${host.id}/fs/read?cwd=/repo&path=huge.log`, { headers });
  assert.equal(bigRead.status, 413);
  const bigDl = await app.request(`/api/hosts/${host.id}/fs/download?cwd=/repo&path=huge.log`, { headers });
  assert.equal(bigDl.status, 413);
});

test("changes supports summary-first listing, on-demand single-file diffs, token stripping and cache invalidation", async () => {
  const dir = mkdtempSync(join(tmpdir(), "lp-ws-diff-"));
  const store = new Store(dir);
  const hosts = new Hosts();
  let diffCalls = 0;
  hosts.clients.set("h", {
    driver: {
      getCheckoutDiff: async () => {
        diffCalls++;
        return {
          cwd: "/repo",
          baseRef: "master",
          files: [
            {
              path: "src/a.ts",
              additions: 1,
              deletions: 0,
              hunks: [
                {
                  oldStart: 1,
                  oldCount: 0,
                  newStart: 1,
                  newCount: 1,
                  lines: [{ type: "add", content: "const x = 1;", tokens: [{ text: "const", style: "kw" }] }],
                },
              ],
            },
          ],
        };
      },
      getCommitFileDiff: async () => ({
        file: {
          path: "src/a.ts",
          hunks: [{ oldStart: 1, oldCount: 0, newStart: 1, newCount: 1, lines: [{ type: "add", content: "a", tokens: [{ text: "a", style: null }] }] }],
        },
      }),
      checkoutCommit: async () => ({ sha: "abc1234" }),
    },
  } as never);
  const app = createApp(store, hosts, "tok", dir);
  const headers = { authorization: "Bearer tok", "content-type": "application/json" };
  try {
    const summaryRes = await app.request("/api/hosts/h/changes?cwd=/repo&mode=uncommitted&summary=1", { headers });
    assert.equal(summaryRes.status, 200);
    const summary = await summaryRes.json();
    assert.equal(summary.files.length, 1);
    assert.equal(summary.files[0].path, "src/a.ts");
    assert.equal("hunks" in summary.files[0], false);
    assert.equal(diffCalls, 1);

    const fileRes = await app.request("/api/hosts/h/changes?cwd=/repo&mode=uncommitted&path=src%2Fa.ts", { headers });
    assert.equal(fileRes.status, 200);
    const fileData = await fileRes.json();
    assert.equal(diffCalls, 1, "single-file fetch reuses cached diff");
    assert.equal(fileData.file.hunks[0].lines[0].content, "const x = 1;");
    assert.equal("tokens" in fileData.file.hunks[0].lines[0], false);

    const missing = await app.request("/api/hosts/h/changes?cwd=/repo&mode=uncommitted&path=src%2Fmissing.ts", { headers });
    assert.equal(missing.status, 404);

    const refreshed = await app.request("/api/hosts/h/changes?cwd=/repo&mode=uncommitted&summary=1", { headers });
    assert.equal(refreshed.status, 200);
    assert.equal(diffCalls, 2, "list summary requests always fetch fresh state");

    const commitRes = await app.request("/api/hosts/h/git/commit", { method: "POST", headers, body: JSON.stringify({ cwd: "/repo" }) });
    assert.equal(commitRes.status, 200);
    await app.request("/api/hosts/h/changes?cwd=/repo&mode=uncommitted&path=src%2Fa.ts", { headers });
    assert.equal(diffCalls, 3, "commit invalidates cached checkout diff for single-file reads");

    const commitDiff = await app.request("/api/hosts/h/git/commit-diff?cwd=/repo&sha=abcdef12&path=src%2Fa.ts", { headers });
    assert.equal(commitDiff.status, 200);
    const commitDiffJson = await commitDiff.json();
    assert.equal("tokens" in commitDiffJson.file.hunks[0].lines[0], false);
  } finally {
    app.dispose();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
