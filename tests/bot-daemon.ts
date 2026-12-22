import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join, posix } from "node:path";

export function daemon(label: string, root: string) {
  let status = "connected", clock = 1_700_000_000_000;
  const listeners = new Set<(s: { status: string }) => void>();
  const state = { hold: "", file: null as any, observers: 0, confirmations: 0, fileReads: 0, fetch: null as any, failSend: false,
    fast: false, pages: [] as any[], mutations: [] as any[], sends: [] as any[], launches: [] as any[], fsEvents: [] as string[], timelines: new Map<string, any[]>() };
  const agents = new Map<string, any>(), workspaces = new Map<string, any>();
  const project = { projectId: "p", projectDisplayName: "demo", projectRootPath: root };
  const watchers = new Map<string, any>();
  function snapshot(kind: string) {
    watchers.get(kind)?.snapshot({ pageInfo: { hasMore: false }, entries: kind === "agents" ? [...agents.values()].map(agent => ({ agent })) : [...workspaces.values()] });
  }
  function observe(kind: string) {
    return { subscribe(o: any) { watchers.set(kind, o); if (state.hold !== kind) snapshot(kind); return () => {}; }, release: async () => { watchers.delete(kind); } };
  }
  function workspace(id: string) {
    workspaces.set(id, { ...project, id, name: `${label} workspace`, workspaceKind: "directory", status: "running", gitRuntime: { currentBranch: "main" },
      githubRuntime: { pullRequest: { number: 3, state: "open" } }, diffStat: { additions: 42, deletions: 8 } });
    snapshot("workspaces");
  }
  function agent(id: string, ws: string, extra: any = {}) {
    const a = { id, workspaceId: ws, cwd: root, provider: "pi", status: "running", updatedAt: new Date(++clock).toISOString(), ...extra };
    agents.set(id, a);
    watchers.get("agents")?.update({ type: "agent_update", payload: { kind: "upsert", agent: a } });
    return a;
  }
  function remove(id: string) {
    agents.delete(id);
    watchers.get("agents")?.update({ type: "agent_update", payload: { kind: "remove", agentId: id } });
  }
  function turn(id: string, messageId: string, text: string, client = true) {
    const list = state.timelines.get(id) ?? [];
    for (const item of [{ type: "user_message", [client ? "clientMessageId" : "messageId"]: messageId }, { type: "assistant_message", text }])
      list.push({ timestamp: new Date(++clock).toISOString(), item });
    state.timelines.set(id, list);
  }
  function launch(input: any, ws: string) {
    const id = (input.agent ?? input).agentId ?? randomUUID();
    state.launches.push(input);
    if (state.fast) turn(id, (input.agent ?? input).clientMessageId, "finished before RPC");
    return agent(id, ws, state.fast ? { status: "idle" } : {});
  }
  const features = { backgroundWorkspaces: true, workspaceFileEditing: true, entityMetadata: true, creationLifecycle: true, fsEntryOps: true,
    nonAgentMessageQueue: true, agentMessageQueue: true, projectList: true, projectAdd: true, projectCreateDirectory: true, projectGithubClone: true,
    agentProfiles: true, daemonStatusRpc: true };
  const driver = {
    getConnectionState: () => ({ status }), subscribeConnectionStatus(fn: (s: { status: string }) => void) { listeners.add(fn); return () => listeners.delete(fn); },
    getLastServerInfoMessage: () => ({ version: "0.21.6", hostname: label, features }), close: async () => {},
    getDaemonStatus: async () => ({ nodePath: label === "mac" ? "/opt/homebrew/bin/node" : "/usr/bin/node" }),
    getDaemonConfig: async () => ({ config: { agentProfiles: [{ name: "builder" }], password: "private" } }),
    observeAgents: () => observe("agents"), observeWorkspaces: () => observe("workspaces"),
    createWorkspace: async (input: any) => {
      const id = input.workspaceId ?? `wks_${randomUUID().slice(0, 8)}`;
      workspace(id);
      return { workspace: workspaces.get(id), agent: launch(input, id) };
    },
    createAgent: async (input: any) => launch(input, input.workspaceId),
    archiveWorkspace: async () => ({ canceled: false }), setWorkspaceTitle: async () => {},
    addProject: async (cwd: string) => { state.mutations.push(["add", cwd]); return { project }; },
    createProjectDirectory: async (options: any) => { state.mutations.push(["create", options]); return { project }; },
    cloneGithubProject: async (options: any) => { state.mutations.push(["clone", options]); return { project }; },
    renameProject: async (...args: unknown[]) => { state.mutations.push(["rename", ...args]); return { customName: args[1] }; },
    removeProject: async () => { state.mutations.push(["delete"]); },
    fetchAgent: async (id: string) => { state.confirmations++; return state.fetch ?? (agents.has(id) ? { agent: agents.get(id) } : null); },
    agentQueue() {}, withdrawAgentQueueItem() {}, promoteAgentQueueItem() {}, listAgentQueue: async () => ({ items: [] }),
    listCommands: async () => ({ commands: [{ name: "compact", description: "Compact context" }] }),
    sendAgentMessage: async (id: string, text: string, options: any) => {
      state.sends.push({ id, text, options });
      if (state.failSend) throw new Error("connection lost");
      return { deliveryStatus: "queued" };
    },
    fetchAgentTimeline: async (id: string, options: any) => {
      state.pages.push(options);
      const list = state.timelines.get(id) ?? [], end = options.cursor?.seq ?? list.length, start = Math.max(end - options.limit, 0);
      return { entries: list.slice(start, end), hasOlder: !!start, startCursor: { epoch: "epoch", seq: start } };
    },
    listDirectory: async (cwd: string, path: string) => ({ entries: readdirSync(join(cwd, path)).map(name => {
      const stat = statSync(join(cwd, path, name)); return { name, kind: stat.isDirectory() ? "directory" : "file", modifiedAt: stat.mtime.toISOString() };
    }) }),
    createFileEntry: async ({ cwd, parentPath, name, kind }: any) => {
      const path = join(cwd, parentPath, name);
      if (kind === "directory") mkdirSync(path); else writeFileSync(path, "", { flag: "wx" });
      return { success: true };
    },
    readFile: async (cwd: string, path: string, requestId: unknown, maxBytes: number) => {
      assert.equal(requestId, undefined); assert.equal(cwd, root);
      state.fileReads++;
      const data = label === "bot" ? readFileSync(join(cwd, path)) : Buffer.from("untrusted file");
      return { path, bytes: data.subarray(0, maxBytes), size: data.length, kind: "text", modifiedAt: "now", revision: "1" };
    },
    writeFile: async ({ cwd, path, content, expectedRevision }: any) => {
      assert.equal(expectedRevision, "1"); writeFileSync(join(cwd, path), content); state.fsEvents.push(`write ${path}`);
      return { status: "written", modifiedAt: new Date().toISOString() };
    },
    renameFileEntry: async ({ cwd, path, name }: any) => {
      state.fsEvents.push(`rename ${path} ${name}`); renameSync(join(cwd, path), join(cwd, posix.dirname(path), name)); return { success: true };
    },
    deleteFileEntry: async ({ cwd, path }: any) => { state.fsEvents.push(`delete ${path}`); unlinkSync(join(cwd, path)); return { success: true }; },
    observeFile: ({ path }: any) => {
      assert.equal(path, ".local/bridge/wakeup"); assert.equal(state.observers++, 0);
      const snap = { initial: { status: "ready" } };
      return { ready: Promise.resolve(snap), subscribe(o: any) { state.file = o; o.snapshot(snap); return () => {}; },
        release: async () => { state.observers--; state.file = null; } };
    },
  };
  const api = { dispose() {}, projects: { list: async () => ({ projects: [project] }) },
    providers: { snapshot: async () => ({ entries: [{ provider: "pi", models: [{ id: "ok" }, { id: "bad", isSelectable: false }] }, { provider: "no", enabled: false }] }) } };
  return { driver, api, state, workspaces, workspace, agent, turn, remove, snapshot, features,
    connect(next: string) { status = next; for (const fn of [...listeners]) fn({ status }); } };
}
