import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/server/app.ts";
import { Hosts } from "../src/server/hosts.ts";
import { Store } from "../src/server/store.ts";

function setupBotApp(t: test.TestContext) {
  const home = mkdtempSync(join(tmpdir(), "lp-folders-"));
  const store = new Store(home);
  const hosts = new Hosts();
  const host = store.addHost("dev", "ws://localhost:6767");
  const cwd = "/home/test/.litepaseo-bot";
  const features = {
    backgroundWorkspaces: true, entityMetadata: true, creationLifecycle: true,
    workspaceFileEditing: true, fsEntryOps: true, nonAgentMessageQueue: true,
  };
  const workspaces: any[] = [];
  const agents: any[] = [];
  const driver: any = {
    getConnectionState: () => ({ status: "connected" }),
    getLastServerInfoMessage: () => ({ version: "0.21.6", features }),
    subscribeConnectionStatus: () => () => {},
    close: async () => {},
    observeAgents: () => ({ subscribe: () => () => {}, release: async () => {} }),
    observeWorkspaces: () => ({ subscribe: () => () => {}, release: async () => {} }),
    createWorkspace: async (input: any) => {
      workspaces.push({ id: input.workspaceId, projectId: "bot-proj", name: input.title });
      agents.push({ id: input.agent.agentId, workspaceId: input.workspaceId });
      return { workspace: { id: input.workspaceId, projectId: "bot-proj" }, agent: { id: input.agent.agentId } };
    },
    archiveWorkspace: async () => ({ canceled: false }),
    restoreWorkspace: async () => ({}),
  };
  const api = { dispose: async () => {}, projects: { list: async () => ({ projects: [] }) } };
  hosts.attach(host.id, driver, api as never);
  store.setBotConfig({
    enabled: true,
    hostId: host.id,
    botCwd: cwd,
    projectId: "bot-proj",
    provider: "pi",
    model: "test",
    configGeneration: 1,
  });
  const app = createApp(store, hosts, "test", home);
  t.after(async () => {
    app.dispose();
    await hosts.close();
    store.close();
    rmSync(home, { recursive: true, force: true });
  });
  const request = async (path: string, method = "GET", body?: unknown, status = 200) => {
    const res = await app.request("/api" + path, {
      method,
      headers: { authorization: "Bearer test", ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const data = await res.json();
    assert.equal(res.status, status, `${method} ${path}: ${JSON.stringify(data)}`);
    return data;
  };
  return { store, hostId: host.id, request, app };
}

test("Bot folders CRUD, thread move, folder deletion unfiling, and archived search", async t => {
  const f = setupBotApp(t);

  // Create folders and reject case-insensitive duplicates
  const games = await f.request("/bot/folders", "POST", { name: "Games" }, 201);
  assert.equal(games.name, "Games");
  assert.equal(games.sortOrder, 0);
  await f.request("/bot/folders", "POST", { name: "games" }, 409);

  const tools = await f.request("/bot/folders", "POST", { name: "Tools" }, 201);
  assert.equal(tools.sortOrder, 1);

  const listed = await f.request("/bot/folders");
  assert.deepEqual(listed.folders.map((x: any) => x.name), ["Games", "Tools"]);

  // Reorder folders (Tools first, Games second) and verify omitted folders stay appended
  const ops = await f.request("/bot/folders", "POST", { name: "Ops" }, 201);
  const reordered = await f.request("/bot/folders/reorder", "POST", { ids: [tools.id, games.id] });
  assert.deepEqual(reordered.folders.map((x: any) => x.name), ["Tools", "Games", "Ops"]);
  assert.deepEqual(reordered.folders.map((x: any) => x.sortOrder), [0, 1, 2]);
  const afterReorder = await f.request("/bot/folders");
  assert.deepEqual(afterReorder.folders.map((x: any) => x.name), ["Tools", "Games", "Ops"]);
  await f.request(`/bot/folders/${ops.id}`, "DELETE");

  // Rename folder
  const renamed = await f.request(`/bot/folders/${games.id}`, "PATCH", { name: "Game Dev" });
  assert.equal(renamed.name, "Game Dev");
  await f.request(`/bot/folders/${tools.id}`, "PATCH", { name: "game dev" }, 409);

  // Create thread directly inside folder
  const t1 = await f.request("/bot/threads", "POST", { title: "Shader tweaks", folderId: games.id }, 201);
  assert.equal(t1.folderId, games.id);
  assert.equal(f.store.botThread(t1.workspaceId)?.folderId, games.id);

  // Reject creating thread in nonexistent folder
  await f.request("/bot/threads", "POST", { title: "Oops", folderId: "fld_missing" }, 404);

  // Create unfiled thread and move it to Tools, then back to Unfiled
  const t2 = await f.request("/bot/threads", "POST", { title: "CLI helper" }, 201);
  assert.equal(t2.folderId, null);

  const moved = await f.request(`/bot/threads/${t2.workspaceId}/folder`, "POST", { folderId: tools.id });
  assert.equal(moved.folderId, tools.id);

  // Deleting Games folder moves t1 back to Unfiled without deleting t1
  await f.request(`/bot/folders/${games.id}`, "DELETE");
  assert.equal(f.store.botThread(t1.workspaceId)?.folderId, null);
  assert.equal(f.store.botThread(t1.workspaceId)?.archivedAt, null);

  // Move t2 back to Unfiled
  const unfiled = await f.request(`/bot/threads/${t2.workspaceId}/folder`, "POST", { folderId: null });
  assert.equal(unfiled.folderId, null);

  // Archived server-side search
  await f.request(`/bot/threads/${t1.workspaceId}/archive`, "POST", {});
  await f.request(`/bot/threads/${t2.workspaceId}/archive`, "POST", {});

  const allArchived = await f.request("/bot/threads/archived");
  assert.equal(allArchived.items.length, 2);

  const searchShader = await f.request("/bot/threads/archived?q=SHADER");
  assert.equal(searchShader.items.length, 1);
  assert.equal(searchShader.items[0].workspaceId, t1.workspaceId);

  const searchNone = await f.request("/bot/threads/archived?q=nonexistent");
  assert.equal(searchNone.items.length, 0);
});

test("BotManager.update preserves concurrent folder move/delete during remote RPC", async t => {
  const home = mkdtempSync(join(tmpdir(), "lp-folders-race-"));
  const store = new Store(home);
  const hosts = new Hosts();
  const host = store.addHost("dev", "ws://localhost:6767");
  let releaseRename!: () => void;
  const renameGate = new Promise<void>(resolve => { releaseRename = resolve; });
  let renameStarted!: () => void;
  const renameStartedPromise = new Promise<void>(resolve => { renameStarted = resolve; });
  const driver: any = {
    getConnectionState: () => ({ status: "connected" }),
    getLastServerInfoMessage: () => ({
      version: "0.21.6",
      features: { backgroundWorkspaces: true, entityMetadata: true, creationLifecycle: true, workspaceFileEditing: true, fsEntryOps: true, nonAgentMessageQueue: true },
    }),
    subscribeConnectionStatus: () => () => {},
    close: async () => {},
    observeAgents: () => ({ subscribe: () => () => {}, release: async () => {} }),
    observeWorkspaces: () => ({ subscribe: () => () => {}, release: async () => {} }),
    createWorkspace: async (input: any) => ({
      workspace: { id: input.workspaceId, projectId: "bot-proj" },
      agent: { id: input.agent.agentId },
    }),
    setWorkspaceTitle: async () => {
      renameStarted();
      await renameGate;
    },
  };
  hosts.attach(host.id, driver, { dispose: async () => {}, projects: { list: async () => ({ projects: [] }) } } as never);
  store.setBotConfig({ enabled: true, hostId: host.id, botCwd: "/home/test/.litepaseo-bot", projectId: "bot-proj", provider: "pi", model: "test", configGeneration: 1 });
  const app = createApp(store, hosts, "test", home);
  t.after(async () => { app.dispose(); await hosts.close(); store.close(); rmSync(home, { recursive: true, force: true }); });
  const req = async (path: string, method = "GET", body?: unknown) => {
    const res = await app.request("/api" + path, {
      method,
      headers: { authorization: "Bearer test", ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, data: await res.json() };
  };

  const folder = (await req("/bot/folders", "POST", { name: "Tools" })).data;
  const thread = (await req("/bot/threads", "POST", { title: "Before" })).data;
  // Start rename RPC (blocks on renameGate while thread.folderId is null)
  const renamePromise = req(`/bot/threads/${thread.workspaceId}/title`, "POST", { title: "After" });
  await renameStartedPromise;
  // Move thread into folder while rename RPC is in flight
  assert.equal((await req(`/bot/threads/${thread.workspaceId}/folder`, "POST", { folderId: folder.id })).status, 200);
  releaseRename();
  const renamed = await renamePromise;
  assert.equal(renamed.status, 200);
  assert.equal(renamed.data.title, "After");
  assert.equal(renamed.data.folderId, folder.id);
  assert.equal(store.botThread(thread.workspaceId)?.folderId, folder.id);
});
