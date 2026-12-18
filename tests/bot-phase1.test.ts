import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import { expandBotLearnSlashPrompt } from "../src/shared/bot-prompt.ts";
import { expandComposerSlashPrompt } from "../src/web/composer-input.ts";
import { splitUserSystemEnvelopes } from "../src/web/structured-content.ts";
import { createApp } from "../src/server/app.ts";
import { BotManager } from "../src/server/bot-manager.ts";
import { BotRepo, mergeProjects, resolveBotHome } from "../src/server/bot-repo.ts";
import { HttpError } from "../src/server/route-context.ts";
import { Hosts } from "../src/server/hosts.ts";
import { Store } from "../src/server/store.ts";

const cwd = "/home/test/.litepaseo-bot";
const visible = { projectId: "ordinary", projectDisplayName: "Repo", projectRootPath: "/repo", projectKind: "git" };
const hidden = { ...visible, projectId: "secret-project", projectDisplayName: "Bot repo", projectRootPath: cwd.toUpperCase() + "/" };
const project = { projectId: "same", name: "App | Linux\nproject", path: "/code/App" };

test("projects.md preserves prose, distinct hosts, escaping and offline rows, without duplicating them on retry", () => {
  const sources = ["linux", "mac"].map(hostId => ({ hostId, label: hostId, projects: [project, project] }));
  const text = mergeProjects("My header", sources) + "\nUser notes\n";
  assert.ok(text.startsWith("My header"));
  assert.equal(text.split("App \\| Linux<br>project").length, 3);
  const next = [sources[0], { ...sources[1], projects: null }];
  const changed = mergeProjects(text, next);
  assert.match(changed, /mac .*\(offline\)/);
  assert.ok(changed.endsWith("\nUser notes\n"));
  assert.equal(mergeProjects(changed, next), changed);
  assert.equal(mergeProjects(changed, sources), text);
  assert.throws(() => mergeProjects("<!-- litepaseo:projects:start -->\nnotes", sources), /markers/);
});

function fixture(t: TestContext, setup?: (store: Store) => void, options?: Parameters<typeof createApp>[4]) {
  const home = mkdtempSync(join(tmpdir(), "lp-bot-"));
  const store = new Store(home), hosts = new Hosts();
  setup?.(store);
  const host = store.addHost("laptop", "ws://localhost:6767");
  const hostId = host.id;
  const dirs = new Set(["/", "/home", "/home/test", cwd, `${cwd}/.git`, `${cwd}/.local`, `${cwd}/.local/bridge`]);
  const files = new Map([[`${cwd}/AGENTS.md`, "User instructions"], [`${cwd}/.gitignore`, "notes\n"], [`${cwd}/.local/notes`, "scratch"]]);
  const features = { backgroundWorkspaces: true, entityMetadata: true, creationLifecycle: true, workspaceFileEditing: true,
    fsEntryOps: true, nonAgentMessageQueue: true, workspacePinning: true, archivedAgentsFilter: true, workspaceArchiveList: true, commitsList: true };
  const info = { version: "0.21.6", features };
  const observers = new Map<string, any>(), subscriptions: { type: string; includeBackground?: boolean }[] = [];
  const calls: any[] = [];
  const ws = (id: string, extra = {}) => ({ ...visible, id, status: "done", name: id, workspaceKind: "directory", ...extra });
  const agent = (id: string, workspaceId: string, extra = {}) => ({ id, workspaceId, provider: "pi", cwd: "/repo", status: "idle",
    capabilities: { supportsRewindConversation: true }, updatedAt: new Date().toISOString(), ...extra });
  const workspaces = [ws("normal"), ws("plugin", { background: true }), ws("private", { ...hidden, background: true })];
  const agents = [agent("plain", "normal"), agent("plugin-tab", "plugin"), agent("background", "normal", { background: true }),
    agent("private-tab", "private", { cwd }), agent("marked", "private", { metadata: { litepaseoBot: true } })];
  const archived = new Set<string>();
  const snapshot = () => {
    const pageInfo = { hasMore: false, nextCursor: null };
    observers.get("workspaces")?.snapshot({ pageInfo, entries: workspaces.filter(w => !archived.has(w.id)), emptyProjects: [hidden] });
    observers.get("agents")?.snapshot({ pageInfo, entries: agents.filter(a => !archived.has(a.workspaceId)).map(agent => ({ agent })) });
  };
  const observe = (type: string) => (options: { includeBackground?: boolean }) => {
    assert.ok(!observers.has(type), "one live observer per directory");
    subscriptions.push({ type, includeBackground: options.includeBackground });
    return { subscribe(o: any) { observers.set(type, o); snapshot(); return () => {}; }, release: async () => { observers.delete(type); } };
  };
  let canceled = false, conflict = false, transient = "";
  const driver = {
    getConnectionState: () => ({ status: "connected" }), getLastServerInfoMessage: () => info,
    subscribeConnectionStatus: () => () => {}, close: async () => {},
    observeAgents: observe("agents"), observeWorkspaces: observe("workspaces"),
    getDirectorySuggestions: async (input: unknown) => { assert.deepEqual(input, { query: "~" }); return { directories: ["/home/test/src", "/home/test/docs"] }; },
    listDirectory: async (root: string, path: string) => {
      const parent = posix.join(root, path);
      if (!dirs.has(parent)) throw new Error(`ENOENT: ${parent}`);
      const entries = [...dirs, ...files.keys()].filter(f => f !== parent && posix.dirname(f) === parent).map(f => ({
        name: posix.basename(f), path: posix.relative(root, f), kind: dirs.has(f) ? "directory" : "file",
      }));
      return { entries };
    },
    createFileEntry: async (input: any) => {
      const path = posix.join(input.cwd, input.parentPath, input.name);
      if (!dirs.has(posix.dirname(path)) || dirs.has(path) || files.has(path)) return { success: false, error: "Cannot create" };
      if (input.kind === "directory") dirs.add(path); else files.set(path, "");
      return { success: true };
    },
    observeFile: ({ cwd, path }: any) => ({ ready: Promise.resolve({ initial: path === transient ? { status: "error", error: "busy" }
      : { status: files.has(posix.join(cwd, path)) ? "ready" : "missing" } }), release: async () => {} }),
    readFile: async (root: string, path: string, requestId: undefined, limit: number) => {
      assert.equal(requestId, undefined); assert.equal(limit, 1_048_576);
      const content = files.get(posix.join(root, path));
      assert.notEqual(content, undefined, path);
      const bytes = Buffer.from(content!);
      return { bytes, size: bytes.length, kind: "text", modifiedAt: "now", revision: String(bytes.length) };
    },
    writeFile: async (input: any) => {
      const path = posix.join(input.cwd, input.path);
      if (conflict && input.path === "projects.md") {
        conflict = false;
        files.set(path, "Concurrent edit\n" + files.get(path));
      }
      if (input.expectedModifiedAt !== "now" || input.expectedRevision !== String(Buffer.byteLength(files.get(path)!)))
        return { status: "conflict", version: { status: "ready" } };
      files.set(path, input.content);
      return { status: "written", modifiedAt: "now", revision: String(Buffer.byteLength(input.content)) };
    },
    createWorkspace: async (input: any) => {
      calls.push(input);
      const workspace = ws(input.workspaceId, { ...hidden, background: input.background, metadata: input.metadata });
      const a = agent(input.agent.agentId, workspace.id, { cwd, metadata: input.agent.metadata });
      workspaces.push(workspace); agents.push(a); snapshot();
      return { workspace, agent: a };
    },
    createAgent: async (input: any) => {
      calls.push(input);
      const a = agent(input.agentId, input.workspaceId);
      agents.push(a); snapshot(); return a;
    },
    archiveWorkspace: async (id: string) => {
      if (!canceled) { archived.add(id); snapshot(); }
      return { canceled, error: null };
    },
    restoreWorkspace: async (id: string) => { archived.delete(id); snapshot(); },
    undoWorkspaceArchive: async (id: string) => { archived.delete(id); snapshot(); },
    importAgent: async () => ({ id: "imported" }),
    removeProject: async () => ({ removedWorkspaceIds: [] }),
    setWorkspaceTitle: async (id: string, title: string) => calls.push({ id, title }),
    setWorkspacePinned: async (id: string, pinned: boolean) => calls.push({ id, pinned }),
    listArchivedWorkspaces: async () => ({ workspaces: ["normal", ...archived].map(workspaceId => ({ workspaceId, agents: [], projectId: "ordinary" })) }),
    fetchAgentHistory: async () => ({ entries: ["normal", ...archived].map(id => ({ agent: agent(id, id, { archivedAt: "now" }) })) }),
    listProjectSuggestions: async () => ({ suggestions: [hidden, visible].map(p => ({ rootPath: p.projectRootPath })) }),
    fetchRecentProviderSessions: async () => ({ entries: [hidden, visible].map(p => ({ cwd: p.projectRootPath })) }),
    fetchAgentTimeline: async () => ({ epoch: "test", window: { minSeq: 1, maxSeq: 1, nextSeq: 2 }, entries: [
      { seqStart: 1, seqEnd: 1, item: { type: "assistant_message", text: "answer" }, provider: "pi", timestamp: new Date().toISOString() },
    ] }),
    rewindAgent: async (...args: unknown[]) => calls.push(args),
    listCheckoutCommits: async () => ({ commits: [{ sha: "deadbeef", files: [{ path: "AGENTS.md" }, { path: ".local/bridge/request" }] }] }),
    getCommitFileDiff: async (...args: unknown[]) => ({ file: { args } }),
  };
  const api = {
    dispose: async () => {}, projects: { list: async () => ({ projects: [visible, hidden] }) },
    providers: { snapshot: async () => ({ entries: [{ provider: "pi", models: [{ id: "test" }] }] }) },
    agents: { ref: (id: string) => ({
      send: async (text: string) => calls.push({ id, text }),
      archive: async () => { calls.push({ archive: id }); },
    }) },
  };
  const attach = () => hosts.attach(hostId, driver as never, api as never);
  hosts.add = attach;
  attach();
  const pushes: { title: string; url: string }[] = [];
  const app = createApp(store, hosts, "test", home, {
    ...options,
    pushSender: { send: async (_sub, data) => { pushes.push(JSON.parse(data)); } },
  });
  t.after(async () => { app.dispose(); await hosts.close(); store.close(); rmSync(home, { recursive: true, force: true }); });
  const request = async (path: string, method = "GET", body?: unknown, status = 200) => {
    const response = await app.request("/api" + path, { method, headers: { authorization: "Bearer test", "content-type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body) });
    const data = await response.json();
    assert.equal(response.status, status, `${method} ${path}: ${JSON.stringify(data)}`);
    return data;
  };
  async function stream(path: string, last: string) {
    const controller = new AbortController();
    const res = await app.request("/api" + path, { signal: controller.signal, headers: { authorization: "Bearer test" } });
    const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
    let text = "";
    try {
      while (!text.includes(`"type":"${last}"`)) {
        const { done, value } = await reader.read();
        assert.equal(done, false);
        text += value;
      }
      return text;
    } finally { controller.abort(); await reader.cancel(); }
  }
  const enable = (status = 200) => request("/bot/enable", "POST", { hostId, existing: true, provider: "pi", model: "test", providerOptions: { custom: true } }, status);
  return { request, enable, stream, hostId, hosts, store, app, driver, api, files, dirs, calls, subscriptions, info, observers, pushes, agent,
    cancel: (v: boolean) => { canceled = v; }, conflict: () => { conflict = true; }, transient: (p: string) => { transient = p; } };
}

test("Bot composer expands /learn only in Bot threads, with a foldable notice and optional focus", () => {
  for (const raw of ["/learned", "please /learn", "/Learn"]) assert.deepEqual(expandBotLearnSlashPrompt(raw), { expanded: false, text: raw });
  assert.match(expandBotLearnSlashPrompt("/learn").text, /^Save this task.*\n\n<system-notice kind="bot-learn"/);
  const raw = "/learn Release checks\nfor macOS";
  assert.deepEqual(expandComposerSlashPrompt(raw, false, false), { expanded: false, text: raw });
  const result = expandComposerSlashPrompt(raw, true, true);
  assert.ok(result.expanded);
  const segments = splitUserSystemEnvelopes(result.text);
  assert.deepEqual(segments?.[0], { type: "text", text: "Release checks\nfor macOS" });
  assert.equal(segments?.[1].type, "system");
  assert.match(result.text, /skills\/<kebab-name>\.md/);
  assert.match(result.text, /Never write secrets or credentials/);
  assert.match(result.text, /git add -- <files> && git commit -m "\.\.\." -- <files>/);
  for (const bot of [false, true]) assert.match(expandComposerSlashPrompt("/ui demo", bot, true).text, /kind="ui-hint"/);
});

test("Bot thread auto-title uses shared AI helper, validates membership and publishes Paseo and SQLite changes", async t => {
  const f = fixture(t, undefined, {
    pi: { detect: async () => ({ available: true, models: [] }), complete: async ({ input }) => {
      assert.deepEqual(JSON.parse(input).conversation, [{ role: "assistant", text: "answer" }]);
      return '{"title":"Pi title"}';
    } },
    fetch: async () => Response.json({ choices: [{ message: { content: '{"title":"API title"}' } }] }),
  });
  const { thread } = await f.enable(), ws = thread.workspaceId;
  const route = `/bot/threads/${ws}/auto-title`;
  const timeline = t.mock.method(f.driver, "fetchAgentTimeline");
  const agentId = f.calls[0].agent.agentId;
  await f.request(route, "POST", {}, 409);
  await f.request("/next-suggestion", "PUT", { provider: "pi", autoTitle: true });
  await f.request(route, "POST", { agentId: "plain" }, 409);
  assert.equal(timeline.mock.callCount(), 0);
  assert.deepEqual(await f.request(route, "POST"), { title: "Pi title", previousTitle: thread.title });
  assert.deepEqual(timeline.mock.calls[0].arguments, [agentId, { direction: "tail", limit: 200, projection: "projected", wholeTurns: false }]);
  assert.deepEqual(f.calls.at(-1), { id: ws, title: "Pi title" });
  assert.equal(f.store.botThread(ws)?.title, "Pi title");
  assert.match(await f.stream("/bot/stream", "threads"), /"title":"Pi title"/);
  await f.request("/next-suggestion", "PUT", { provider: "openai", apiKey: "fake", autoTitle: true });
  assert.deepEqual(await f.request(route, "POST", { agentId }), { title: "API title", previousTitle: "Pi title" });
  await f.request(`/bot/threads/${ws}/title`, "POST", { title: "Pi title" });
  assert.equal(f.store.botThread(ws)?.title, "Pi title");
});

test("Fork Bot thread launches with bounded text context, title and initial prompt", async t => {
  const f = fixture(t);
  await f.enable();
  const context = { type: "text", mimeType: "text/plain", title: "Conversation", contextKind: "fork", text: "captured" };
  for (const attachments of [Array(6).fill(context), [{ ...context, text: "x".repeat(500_001) }], [{ ...context, type: "file" }]])
    await f.request("/bot/threads", "POST", { attachments }, 400);
  assert.equal(f.calls.length, 1);
  const title = "Fork · Report", prompt = "Check the results";
  const attachments = [context, ...Array(4).fill({ ...context, text: "x".repeat(500_000) })];
  const thread = await f.request("/bot/threads", "POST", { title, prompt, attachments }, 201);
  assert.equal(thread.title, title);
  const launch = f.calls.at(-1);
  assert.equal(launch.title, title);
  assert.equal(launch.agent.initialPrompt, prompt);
  assert.deepEqual(launch.agent.attachments, attachments);
});

test("capabilities, non-destructive seeding, protected lazy files, optimistic sync and Git", async t => {
  const f = fixture(t);
  f.info.version = "0.21.5";
  assert.match((await f.enable(409)).error, /0.21.6/);
  f.info.version = "0.21.6";
  f.info.features.entityMetadata = false;
  assert.match((await f.enable(409)).error, /entityMetadata/);
  f.info.features.entityMetadata = true;
  f.transient("CLAUDE.md");
  await f.enable(409);
  assert.equal(f.files.has(`${cwd}/CLAUDE.md`), false);
  f.transient("");
  await f.enable();
  assert.equal(f.files.get(`${cwd}/AGENTS.md`), "User instructions");
  assert.match(f.files.get(`${cwd}/.gitignore`)!, /^notes\n+\.local\//);
  assert.ok(f.dirs.has(`${cwd}/tasks/active`));
  assert.ok(f.files.has(`${cwd}/templates/instance.md`));
  f.conflict();
  f.files.set(`${cwd}/projects.md`, "My notes");
  await f.request("/bot/sync-projects", "POST");
  assert.match(f.files.get(`${cwd}/projects.md`)!, /^Concurrent edit\nMy notes/);
  assert.doesNotMatch(f.files.get(`${cwd}/projects.md`)!, /secret-project/);
  const list = (await f.request("/bot/files?path=.")).entries.map((e: any) => e.name);
  assert.ok(list.includes(".gitignore") && !list.includes(".git") && !list.includes(".local"));
  assert.deepEqual((await f.request("/bot/files?path=.local&includeLocal=1")).entries.map((e: any) => e.name), ["notes"]);
  await f.request("/bot/file?path=.local/bridge/wakeup&includeLocal=1", "GET", undefined, 403);
  await f.request("/bot/files", "POST", { path: "projects/test.md", kind: "file" }, 201);
  const file = await f.request("/bot/file?path=projects/test.md");
  const change = { path: file.path, expectedModifiedAt: file.modifiedAt, expectedRevision: file.revision, content: "my edits" };
  await f.request("/bot/file", "PUT", change);
  await f.request("/bot/file", "PUT", change, 409);
  for (const path of [".git/config", ".local/bin", ".LOCAL/notes", "../x", "/etc/passwd", "notes/../.git/config", "x\\.git\\config"]) {
    await f.request("/bot/file", "PUT", { ...change, path }, 403);
    await f.request("/bot/files", "POST", { path, kind: "file" }, 403);
  }
  assert.deepEqual((await f.request("/bot/git/commits")).commits[0].files, [{ path: "AGENTS.md" }]);
  assert.deepEqual((await f.request("/bot/git/diff?sha=deadbeef&path=AGENTS.md")).file.args, [cwd, "deadbeef", "AGENTS.md"]);
});

test("BotRepo.commits skips unsupported and non-Git directories and handles a disappearing repo", async t => {
  const f = fixture(t);
  const repo = new BotRepo(f.hosts.get(f.hostId).driver, cwd);
  const list = t.mock.method(f.driver, "listCheckoutCommits");
  f.info.features.commitsList = false;
  assert.deepEqual(await repo.commits(), { commits: [] });
  f.info.features.commitsList = true;
  f.dirs.delete(`${cwd}/.git`);
  assert.deepEqual(await repo.commits(), { commits: [] });
  assert.equal(list.mock.callCount(), 0);
  f.dirs.add(`${cwd}/.git`);
  for (const error of [Object.assign(new Error("missing"), { code: "NOT_GIT_REPO" }), new Error("fatal: not a git repository")]) {
    list.mock.mockImplementationOnce(async () => { throw error; });
    assert.deepEqual(await repo.commits(), { commits: [] });
  }
  list.mock.mockImplementationOnce(async () => { throw new Error("Host disconnected"); });
  await assert.rejects(repo.commits(), /Host disconnected/);
});

test("resolveBotHome creates only missing .local descendants and repairs without walking to /home or /", async t => {
  const f = fixture(t), driver = f.hosts.get(f.hostId).driver;
  const list = t.mock.method(f.driver, "listDirectory");
  const path = "/home/test/.local/share/litepaseo-bot";
  assert.equal(await resolveBotHome(driver, "~/.local/share/litepaseo-bot", "new"), path);
  assert.ok(f.dirs.has(path));
  await assert.rejects(resolveBotHome(driver, path, "new"), /already exists/);
  f.dirs.delete(path);
  f.dirs.delete(posix.dirname(path));
  assert.equal(await resolveBotHome(driver, path, "repair"), path);
  assert.ok(f.dirs.has(path));
  assert.ok(list.mock.calls.every(call => call.arguments[0].startsWith("/home/test")));
  list.mock.resetCalls();
  assert.equal(await resolveBotHome(driver, path, "repair"), path);
  assert.deepEqual(list.mock.calls.map(call => call.arguments), [[path, "."]]);
  for (const part of [".", "..", "", ".GiT", "a:b", "a\\b", "a\0b"])
    await assert.rejects(resolveBotHome(driver, `/home/test/${part}/bot`, "new"), /Invalid Bot directory/);
  assert.equal(list.mock.callCount(), 1);
});

test("ordinary create, import, workspace mutations and project removal reject Bot targets", async t => {
  const f = fixture(t), root = `/hosts/${f.hostId}`;
  const { thread, config } = await f.enable();
  const workspaceId = thread.workspaceId;
  for (const target of [{ cwd }, { cwd: "/repo", workspaceId }]) {
    await f.request(root + "/agents", "POST", { ...target, provider: "pi", idempotencyKey: randomUUID() }, 409);
    await f.request(root + "/import-session", "POST", { ...target, providerId: "pi", providerHandleId: "handle" }, 409);
  }
  const base = `${root}/workspaces/${workspaceId}/`;
  await f.request(base + "pin", "POST", { pinned: true }, 409);
  await f.request(base + "title", "POST", { title: "ordinary" }, 409);
  await f.request(base + "archive", "POST", {}, 409);
  await f.request(`${root}/projects/${config.projectId}`, "DELETE", undefined, 409);
  await f.request(`/bot/threads/${workspaceId}/archive`, "POST");
  await f.request(base + "restore", "POST", {}, 409);
  await f.request(base + "undo-archive", "POST", {}, 409);
  assert.ok(f.store.botThread(workspaceId)?.archivedAt);
  assert.equal(f.calls.length, 1);
});

test("Bot labels and attention use only active Bot workspaces on the configured host", async t => {
  const f = fixture(t);
  await f.request("/bot/labels", "GET", undefined, 409);
  const { thread: { workspaceId } } = await f.enable();
  const path = `/bot/threads/${workspaceId}`;
  const label = { name: "On call", color: "teal" };
  assert.deepEqual(await f.request("/bot/labels"), { labels: [] });
  await f.request(`${path}/labels`, "POST", { ...label, assigned: true }, 409);
  await f.request("/bot/labels/On%20call", "DELETE", undefined, 409);
  const calls: unknown[] = [];
  Object.assign(f.driver, {
    listWorkspaceLabels: async () => ({ labels: [label] }),
    setWorkspaceLabel: async (input: unknown) => { calls.push(input); return { ok: true }; },
    deleteWorkspaceLabel: async (input: unknown) => { calls.push(input); return { ok: true }; },
    clearWorkspaceAttention: async (id: string) => calls.push(["read", id]),
    markWorkspaceUnread: async (id: string) => calls.push(["unread", id]),
  });
  assert.deepEqual(await f.request("/bot/labels"), { labels: [label] });
  for (const input of [{ ...label, assigned: 0 }, { ...label, assigned: true, color: "lime" }, { name: " ", assigned: true }, { ...label }])
    await f.request(`${path}/labels`, "POST", input, 400);
  await f.request(`${path}/labels`, "POST", { ...label, assigned: true });
  await f.request(`${path}/labels`, "POST", { name: label.name, assigned: false });
  await f.request(`${path}/unread`, "POST");
  await f.request(`${path}/read`, "POST");
  await f.request("/bot/labels/On%20call", "DELETE");
  await f.request(`${path}/archive`, "POST");
  for (const id of ["normal", "private", workspaceId]) {
    for (const op of ["labels", "read", "unread"]) await f.request(`/bot/threads/${id}/${op}`, "POST", { ...label, assigned: true }, 404);
  }
  assert.deepEqual(calls, [{ workspaceId, label, assigned: true }, { workspaceId, label: { ...label, color: "blue" }, assigned: false },
    ["unread", workspaceId], ["read", workspaceId], { name: label.name }]);
});

test("Bot thread stream forwards workspace-only label and unread changes without persisting them", async t => {
  const f = fixture(t);
  const { thread: { workspaceId } } = await f.enable();
  const response = await f.app.request("/api/bot/stream", { headers: { authorization: "Bearer test" }, signal: AbortSignal.timeout(5000) });
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  t.after(() => reader.cancel());
  async function nextThreads() {
    while (true) {
      const { value, done } = await reader.read();
      assert.ok(!done);
      if (value.startsWith('data: {"type":"threads"')) return JSON.parse(value.slice(6));
    }
  }
  assert.equal((await nextThreads()).snapshot[0].workspaceId, workspaceId);
  const update = (labels: string[], status: string) => f.observers.get("workspaces").update({ type: "workspace_update",
    payload: { kind: "upsert", workspace: { ...hidden, id: workspaceId, name: "Bot", workspaceKind: "directory", background: true, labels, status } } });
  update(["On call"], "attention");
  const changed = (await nextThreads()).changes[0];
  assert.equal(changed.key, workspaceId);
  assert.deepEqual(changed.value.labels, ["On call"]);
  assert.equal(changed.value.unread, true);
  const pinned = await f.request(`/bot/threads/${workspaceId}/pin`, "POST", { pinned: true });
  assert.deepEqual(pinned.labels, ["On call"]);
  assert.equal(f.store.botThread(workspaceId)?.labels, undefined);
  await nextThreads();
  update([], "done");
  const cleared = (await nextThreads()).changes[0].value;
  assert.equal(cleared.labels, undefined);
  assert.equal(cleared.unread, false);
  assert.equal(cleared.pinned, true);
});

test("Bot thread restore reactivates only tokens revoked by that archive, not repair or closing a tab", async t => {
  const f = fixture(t);
  const { thread } = await f.enable();
  const base = `/bot/threads/${thread.workspaceId}`, repaired = f.calls[0].agent.agentId;
  const now = Date.now();
  t.mock.method(Date, "now", () => now);
  await f.request("/bot/repair", "POST");
  const closed = await f.request(base + "/agents", "POST", {}, 201);
  const active = await f.request(base + "/agents", "POST", {}, 201);
  await f.request(`/hosts/${f.hostId}/agents/${closed.id}/archive`, "POST");
  assert.deepEqual(f.calls.at(-1), { archive: closed.id });
  const revokedAt = (id: string) => f.store.botAgentToken(id)?.revokedAt;
  assert.equal(revokedAt(closed.id), now);
  assert.equal(revokedAt(active.id), null);
  const archived = await f.request(base + "/archive", "POST");
  assert.equal(revokedAt(active.id), archived.archivedAt);
  await f.request(base + "/restore", "POST");
  assert.equal(revokedAt(active.id), null);
  assert.equal(revokedAt(closed.id), now);
  assert.equal(revokedAt(repaired), now);
});

test("Bot config updates propagate project IDs to the mirror and store without restarting directory subscriptions", async t => {
  const f = fixture(t);
  await f.enable();
  const count = f.subscriptions.length;
  await f.request("/bot/config", "PATCH", { model: "updated" });
  const projectId = "discovered";
  f.api.projects.list = async () => ({ projects: [visible, { ...hidden, projectId }] });
  await f.request("/bot/sync-projects", "POST");
  assert.equal(f.store.botConfig()?.projectId, projectId);
  assert.ok(f.hosts.isBotEntry(f.hostId, { projectId }));
  await f.request("/bot/threads", "POST", undefined, 201);
  assert.ok(f.hosts.isBotEntry(f.hostId, { projectId: hidden.projectId }));
  assert.equal(f.subscriptions.length, count);
});

test("Bot creation markers are cleared after startup, failed creation and concurrent config changes", async t => {
  const f = fixture(t, store => store.setSetting("bot-creation:stale", "abandoned"));
  assert.deepEqual(f.store.settingsWithPrefix("bot-creation:"), []);
  await f.enable();
  const create = f.driver.createWorkspace;
  f.driver.createWorkspace = async () => { throw new HttpError(409, "Rejected"); };
  await f.request("/bot/threads", "POST", {}, 409);
  assert.deepEqual(f.store.settingsWithPrefix("bot-creation:"), []);
  f.driver.createWorkspace = async input => {
    assert.equal(f.store.setting(`bot-creation:${input.workspaceId}`), input.agent.agentId);
    await f.request("/bot/config", "PATCH", { model: "changed" });
    return create(input);
  };
  await f.request("/bot/threads", "POST", {}, 409);
  assert.deepEqual(f.store.settingsWithPrefix("bot-creation:"), []);
  assert.equal(f.store.botAgentToken(f.calls.at(-1).agent.agentId), null);
});

test("Bot thread and tab creation return HTTP 400 on malformed optional JSON", async t => {
  const f = fixture(t);
  const { thread } = await f.enable();
  for (const path of ["/bot/threads", `/bot/threads/${thread.workspaceId}/agents`])
    assert.deepEqual(await f.request(path, "POST", "{", 400), { error: "Invalid JSON" });
  assert.equal(f.calls.length, 1);
});

test("/api/bot/stream releases its change listener on disconnect", async t => {
  const f = fixture(t);
  const subscribe = BotManager.prototype.onChange;
  let released = 0;
  const listen = t.mock.method(BotManager.prototype, "onChange", function(this: BotManager, fn: () => void) {
    const stop = subscribe.call(this, fn);
    return () => { released++; return stop(); };
  });
  await f.stream("/bot/stream", "agents");
  assert.equal(listen.mock.callCount(), 1);
  assert.equal(released, 1);
});

test("single Bot mirrors isolate background and registered agents, ordinary directory, queues and direct daemon lists", async t => {
  const f = fixture(t), root = `/hosts/${f.hostId}`;
  const { thread } = await f.enable();
  const ws = thread.workspaceId;
  assert.deepEqual(f.subscriptions.slice(-2).map(s => s.includeBackground), [true, true]);
  assert.deepEqual(f.hosts.agents.snapshot().map(a => a.id), ["plain"]);
  assert.deepEqual(f.hosts.workspaces.snapshot().map(w => w.id), ["normal"]);
  assert.equal(f.hosts.emptyProjects.size, 0);
  assert.ok(f.hosts.botAgents.get(`${f.hostId}:marked`));
  assert.ok(f.hosts.botWorkspaces.get(`${f.hostId}:${ws}`));
  assert.deepEqual(f.hosts.directoryQueues({ [`${f.hostId}:${ws}`]: { count: 1, paused: false } }), {});
  const ordinary = await f.stream("/stream?queues=1", "queue-summary");
  assert.match(ordinary, /bot-summary/);
  assert.ok(!ordinary.includes(ws) && !ordinary.includes("secret-project") && !ordinary.includes("private-tab"));
  const bot = await f.stream("/bot/stream", "agents");
  assert.ok(bot.includes(ws) && !bot.includes(f.calls[0].agent.env.LITEPASEO_BOT_COOKIE));
  await f.request(`/bot/threads/${ws}/archive`, "POST");
  assert.equal((await f.request(root + "/projects")).length, 1);
  assert.equal((await f.request(root + "/project-suggestions")).suggestions.length, 1);
  assert.equal((await f.request(root + "/importable-sessions")).entries.length, 1);
  for (const path of ["archived-workspaces", "archived-agents"]) {
    assert.deepEqual((await f.request(`${root}/${path}`)).map((w: any) => w.workspaceId), ["normal"]);
  }
  f.info.features.workspaceArchiveList = false;
  assert.equal((await f.request(root + "/archived-workspaces")).length, 1);
  await f.request("/bot/disable", "POST");
  assert.equal(f.hosts.botAgents.size, 0);
  assert.ok(f.subscriptions.slice(-2).every(o => !o.includeBackground));
  await f.enable();
  assert.equal(f.observers.size, 2);
});

test("Bot thread lifecycle enrolls tabs, supports chat APIs, rejects canceled archive, paginates, restores and tombstones", async t => {
  const f = fixture(t);
  const { thread } = await f.enable();
  const id = thread.workspaceId, base = `/bot/threads/${id}`;
  const launch = f.calls[0], a = launch.agent;
  assert.match(id, /^wks_[a-f0-9]{16}$/);
  assert.equal(launch.background, true);
  assert.equal(a.cwd, cwd);
  assert.deepEqual(launch.metadata, { litepaseoBot: true, botId: "default" });
  assert.deepEqual(a.metadata, launch.metadata);
  assert.deepEqual(a.providerOptions, { custom: true });
  assert.match(a.systemPrompt, /LitePaseo Bot/);
  const token = f.store.botAgentToken(a.agentId)!;
  assert.equal(token.authMode, "cookie");
  assert.equal(token.cookieSecret, a.env.LITEPASEO_BOT_COOKIE);
  const tab = await f.request(base + "/agents", "POST", {}, 201);
  assert.notEqual(f.store.botAgentToken(tab.id)?.cookieSecret, token.cookieSecret);
  assert.equal(f.hosts.findAgent(tab.key)?.workspaceId, id);
  const agent = `/hosts/${f.hostId}/agents/${tab.id}`;
  await f.request(agent + "/messages", "POST", { text: "Hello", messageId: randomUUID(), behavior: "send" });
  assert.deepEqual(f.calls.at(-1), { id: tab.id, text: "Hello" });
  assert.equal((await f.request(agent + "/config")).models[0].id, "test");
  await f.request(agent + "/rewind", "POST", { mode: "conversation", messageId: "m" });
  assert.equal((await f.request(agent + "/timeline/latest")).rows[0].item.text, "answer");
  await f.request(base + "/pin", "POST", { pinned: true });
  await f.request(base + "/title", "POST", { title: "Named" });
  assert.ok(f.store.botThread(id)?.pinned);
  assert.equal(f.store.botThread(id)?.title, "Named");
  f.cancel(true);
  await f.request(base + "/archive", "POST", {}, 409);
  assert.equal(f.store.botAgentToken(tab.id)?.revokedAt, null);
  f.cancel(false);
  await f.request(base + "/archive", "POST");
  assert.ok(f.store.botAgentToken(tab.id)?.revokedAt);
  const another = await f.request("/bot/threads", "POST", { title: "Other" }, 201);
  await f.request(`/bot/threads/${another.workspaceId}/archive`, "POST");
  const first = await f.request("/bot/threads/archived?limit=1");
  assert.equal(first.nextOffset, 1);
  const second = await f.request("/bot/threads/archived?limit=1&offset=1");
  assert.notEqual(second.items[0].workspaceId, first.items[0].workspaceId);
  await f.request(base + "/restore", "POST");
  assert.deepEqual(f.store.botAgentToken(a.agentId), token);
  await f.request(base, "DELETE");
  assert.ok(f.store.botThread(id)?.deletedAt);
  assert.ok(f.store.botAgentToken(tab.id)?.revokedAt);
  assert.equal((await f.request("/bot/threads/archived")).items.length, 1);
  await f.request(base + "/restore", "POST", {}, 404);
});

test("password rotation reattaches Bot; only genuine host deletion disables and revokes it", async t => {
  const f = fixture(t);
  await f.enable();
  const path = `/hosts/${f.hostId}`;
  f.store.db.exec(`INSERT INTO bot_schedules(id,name,cron,timezone,prompt,target_mode,created_at,updated_at)
    VALUES('job','Job','0 9 * * *','UTC','Run','new',1,1)`);
  const schedule = () => f.store.db.prepare("SELECT status,pause_reason FROM bot_schedules WHERE id='job'").get();
  await f.request(path + "/password", "PUT", { password: "new", changeDaemon: false });
  assert.equal(schedule()?.status, "active");
  assert.ok((await f.request("/bot")).config.enabled);
  assert.equal(f.store.botAgentToken(f.calls[0].agent.agentId)?.revokedAt, null);
  assert.ok(f.subscriptions.slice(-2).every(o => o.includeBackground));
  await f.request(path, "DELETE");
  assert.deepEqual({ ...schedule() }, { status: "paused", pause_reason: "bot_host_removed" });
  assert.equal((await f.request("/bot")).config.enabled, false);
  assert.ok(f.store.botAgentToken(f.calls[0].agent.agentId)?.revokedAt);
});

test("exclusive creation builds missing remote segments; repair only replaces missing files and defaults apply to new tabs", async t => {
  const f = fixture(t);
  const launch = { hostId: f.hostId, provider: "pi", model: "test" };
  await f.request("/bot/enable", "POST", launch, 409);
  const { thread, config } = await f.request("/bot/enable", "POST", { ...launch, botCwd: "~/bots/knowledge" });
  assert.equal(config.botCwd, "/home/test/bots/knowledge");
  assert.ok(f.dirs.has(config.botCwd + "/tasks/archive"));
  const path = config.botCwd + "/AGENTS.md";
  assert.match(f.files.get(path)!, /explicit pathspecs/);
  f.files.delete(path);
  await f.request("/bot/repair", "POST");
  assert.ok(f.files.has(path));
  await f.request("/bot/config", "PATCH", { model: "updated" });
  await f.request(`/bot/threads/${thread.workspaceId}/agents`, "POST", {}, 201);
  assert.equal(f.calls.at(-1).model, "updated");
});

test("Bot transitions reach push and the badge without exposing agent details on the ordinary stream", async t => {
  const f = fixture(t);
  const { thread } = await f.enable();
  const id = f.calls[0].agent.agentId;
  f.store.addSession({ id: "s", secretHash: "x", label: "phone", created: 1, lastSeen: 2, expires: Date.now() + 100_000 });
  f.store.savePushSubscription({ sessionId: "s", endpoint: "https://example.invalid", p256dh: "p", auth: "a", prefs: { attention: true, turns: true }, created: 1 });
  f.observers.get("agents").update({ type: "agent_update", payload: { kind: "upsert", agent: f.agent(id, thread.workspaceId, {
    pendingPermissions: [{ id: "permission", name: "private action", kind: "tool" }],
  }) } });
  assert.equal(f.pushes[0].title, "Bot");
  assert.equal(f.pushes[0].url, `/?bot=${thread.workspaceId}`);
  const events = await f.stream("/stream", "snapshot");
  assert.match(events, /"needs_input":1/);
  assert.ok(!events.includes(id) && !events.includes("private action"));
});
