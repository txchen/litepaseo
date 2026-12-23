import { randomBytes, randomUUID } from "node:crypto";
import { buildBotSystemPrompt } from "../shared/bot-prompt.ts";
import { AGENT_STATE_PRIORITY, laneOf, type AgentState, type BotConfig, type BotFolder, type BotLaunch, type BotSchedule, type BotState, type BotSummary, type BotThread, type ForkContextAttachment } from "../shared/wire.ts";
import { BotBridge } from "./bot-bridge.ts";
import { BotCommands, checkVersion } from "./bot-commands.ts";
import { BotAutoCompactor, type BotAutoCompactorOptions } from "./bot-compactor.ts";
import { BotDispatcher } from "./bot-dispatcher.ts";
import { BotRepo, resolveBotHome, type ProjectSource } from "./bot-repo.ts";
import { normalizeBotPath, type Hosts } from "./hosts.ts";
import { notifyListeners } from "./listeners.ts";
import { HttpError } from "./route-context.ts";
import { BotScheduler } from "./bot-scheduler.ts";
import type { ServerSendQueue } from "./send-queue.ts";
import type { Store } from "./store.ts";
import { VersionedCollection } from "./versioned-collection.ts";

const required = ["backgroundWorkspaces", "entityMetadata", "creationLifecycle", "workspaceFileEditing", "fsEntryOps", "nonAgentMessageQueue"] as const;
const metadata = { litepaseoBot: true, botId: "default" };

export class BotManager {
  readonly dispatcher: BotDispatcher;
  readonly scheduler: BotScheduler;
  readonly compactor: BotAutoCompactor;
  private readonly bridge: BotBridge;
  readonly threads = new VersionedCollection<BotThread>();
  readonly folders = new VersionedCollection<BotFolder>();
  private config: BotConfig | null;
  private readonly store: Store;
  private readonly hosts: Hosts;
  private readonly listeners = new Set<() => void>();
  private readonly stops: (() => void)[];
  private readonly botAgentKeys = new Set<string>();
  private readonly pending = new Set<string>();
  private disposed = false;

  constructor(store: Store, hosts: Hosts, queue: ServerSendQueue, compactorOptions?: BotAutoCompactorOptions) {
    this.store = store;
    this.hosts = hosts;
    for (const [key] of store.settingsWithPrefix("bot-creation:")) store.setSetting(key, null);
    this.config = store.botConfig();
    this.dispatcher = new BotDispatcher(store, hosts, () => this.changed());
    this.compactor = new BotAutoCompactor(store, hosts, {
      ...compactorOptions,
      runExclusive: (ws, fn) => this.dispatcher.runInOrigin(ws, fn),
      hasPendingLocalQueue: (hostId, agentId) => queue.list(hostId, agentId).length > 0,
    });
    this.scheduler = new BotScheduler(store, hosts, queue, this, () => this.changed());
    this.bridge = new BotBridge(store, hosts, new BotCommands(store, hosts, this.dispatcher, this.scheduler, () => this.sync()));
    let workspaceSeq = hosts.botWorkspaces.seq;
    this.stops = [hosts.onHostsChanged(() => this.changed()), hosts.onAgentsChanged(() => {
      // The directory wakeup covers agents and workspaces across all hosts. Only visit changed Bot rows.
      const workspaces = hosts.botWorkspaces;
      if (workspaceSeq === workspaces.seq) return;
      const changes = workspaces.changesSince(workspaceSeq);
      workspaceSeq = workspaces.seq;
      if (!this.config?.enabled) return;
      const prefix = `${this.config.hostId}:`;
      const ids = changes ? changes.filter(c => c.key.startsWith(prefix)).map(c => c.key.slice(prefix.length))
        : this.threads.snapshot().map(t => t.workspaceId);
      const seq = this.threads.seq;
      for (const id of ids) {
        const t = this.threads.get(id);
        if (t) this.publishThread(t);
      }
      if (this.threads.seq !== seq) this.changed();
    }), hosts.onTransition((prev, next) => {
      const key = (next ?? prev!).key;
      const had = this.botAgentKeys.delete(key);
      if (next && hosts.botAgents.get(key)) this.botAgentKeys.add(key);
      else if (!had) return;
      this.changed();
    })];
    if (this.config) void this.activate(this.config);
  }
  private changed() { notifyListeners(this.listeners); }
  onChange(fn: () => void) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  dispose() {
    this.disposed = true;
    this.compactor.dispose();
    this.scheduler.dispose();
    this.bridge.dispose();
    this.dispatcher.dispose();
    for (const stop of this.stops) stop();
    this.listeners.clear();
  }
  private problem(hostId: string) {
    if (this.hosts.state(hostId) !== "connected") return "Host offline";
    const info = this.hosts.get(hostId).driver.getLastServerInfoMessage?.();
    if (!checkVersion(this.hosts.get(hostId).driver))
      return "Upgrade Paseo to 0.21.6 or later.";
    const missing = required.filter(k => info?.features?.[k] !== true);
    return missing.length ? `Upgrade Paseo: missing ${missing.join(", ")}.` : null;
  }
  state(): BotState {
    return { config: this.config, hosts: this.store.hosts().map(({ id, label }) => ({ id, label, problem: this.problem(id) })) };
  }
  summary(): BotSummary {
    const enabled = !!this.config?.enabled;
    const problem = this.config?.enabled && this.problem(this.config.hostId);
    const counts = { needs_input: 0, running: 0, review: 0 };
    let dispatchedNeedsInput = 0;
    if (enabled) {
      // Count once per active Bot thread so a running/waiting thread and its workers do not double-count.
      const own = new Map<string, AgentState>();
      for (const t of this.threads.snapshot()) own.set(t.workspaceId, t.unread ? "unread" : "done");
      for (const a of this.hosts.botAgents.snapshot()) {
        if (!a.workspaceId || !own.has(a.workspaceId)) continue;
        const state = a.state === "done" && a.unread ? "unread" : a.state;
        if (AGENT_STATE_PRIORITY[state] < AGENT_STATE_PRIORITY[own.get(a.workspaceId)!]) own.set(a.workspaceId, state);
      }
      const dispatch = new Map<string, "needs_input" | "waiting">();
      for (const d of this.dispatcher.views.snapshot()) {
        if (d.notifyOnFinish === false || d.callbackStatus === "detached" || d.settledAt || (d.outcome !== "queued" && d.outcome !== "running")) continue;
        if (!own.has(d.botWorkspaceId)) continue;
        if (d.state === "needs_input") dispatch.set(d.botWorkspaceId, "needs_input");
        else if (!dispatch.has(d.botWorkspaceId)) dispatch.set(d.botWorkspaceId, "waiting");
      }
      for (const [id, ownState] of own) {
        const dState = dispatch.get(id);
        const effective = dState && AGENT_STATE_PRIORITY[dState] < AGENT_STATE_PRIORITY[ownState] ? dState : ownState;
        const lane = laneOf(effective);
        if (lane !== "done") counts[lane]++;
        if (effective === "needs_input" && ownState !== "needs_input") dispatchedNeedsInput++;
      }
    }
    return { type: "bot-summary", enabled, dispatchedNeedsInput, counts, alerts: [...(problem ? [problem] : []), ...this.scheduler.alerts.values()] };
  }
  private publishThread(t: BotThread) {
    const workspace = this.hosts.botWorkspaces.get(`${t.hostId}:${t.workspaceId}`);
    const labels = workspace?.labels, unread = workspace?.unread;
    if (this.threads.get(t.workspaceId) === t && t.unread === unread && JSON.stringify(t.labels) === JSON.stringify(labels)) return t;
    const thread = { ...t, labels, unread };
    this.threads.set(t.workspaceId, thread);
    return thread;
  }
  private async activate(config: BotConfig) {
    this.config = config;
    for (const t of this.threads.snapshot()) this.threads.delete(t.workspaceId);
    for (const f of this.folders.snapshot()) this.folders.delete(f.id);
    const records = this.store.botThreads(config.hostId);
    if (config.enabled) {
      for (const f of this.store.botFolders(config.hostId)) this.folders.set(f.id, f);
      for (const t of records) if (!t.archivedAt && !t.deletedAt) this.publishThread(t);
    }
    if (!config.enabled) {
      this.compactor.configure();
      this.scheduler.configure();
      this.dispatcher.configure();
      await this.bridge.configure();
    }
    if (this.disposed || this.config !== config) return;
    await this.hosts.configureBot(config, records.map(t => t.workspaceId));
    if (this.disposed || this.config !== config) return;
    if (config.enabled) {
      this.compactor.configure(config);
      this.scheduler.configure(config);
      this.dispatcher.configure(config);
      await this.bridge.configure(config);
    }
    this.changed();
  }
  private current(config: BotConfig | null) {
    if (this.disposed || this.config !== config) throw new HttpError(409, "Bot configuration changed. Refresh and retry.");
  }
  enabled() {
    if (!this.config?.enabled) throw new HttpError(409, "Enable Bot first.");
    return this.config;
  }
  private driver(hostId: string) {
    const problem = this.problem(hostId);
    if (problem) throw new HttpError(409, problem);
    return this.hosts.get(hostId).driver;
  }
  repo() {
    const { hostId, botCwd } = this.enabled();
    return new BotRepo(this.driver(hostId), botCwd);
  }
  pendingThread(id: string) { return this.pending.has(id); }
  async exclusive<T>(key: string, fn: () => Promise<T>) {
    if (this.pending.has(key)) throw new HttpError(409, "A Bot operation is already in progress.");
    this.pending.add(key);
    try { return await fn(); } finally { this.pending.delete(key); }
  }
  async enable({ hostId, botCwd, existing, ...launch }: BotLaunch & { hostId: string; botCwd: string; existing: boolean }) {
    const before = this.config;
    if (before?.enabled) throw new HttpError(409, "Bot is already enabled.");
    const driver = this.driver(hostId);
    const cwd = await resolveBotHome(driver, botCwd, existing ? "existing" : "new");
    this.current(before);
    const repo = new BotRepo(driver, cwd);
    await repo.seed();
    this.current(before);
    const config: BotConfig = { ...launch, hostId, botCwd: cwd, enabled: true, configGeneration: (before?.configGeneration ?? 0) + 1 };
    await this.sync(repo, config);
    this.current(before);
    if (this.driver(hostId) !== driver) throw new HttpError(409, "Host reconnected. Retry onboarding.");
    this.store.setBotConfig(config);
    await this.activate(config);
    this.current(config);
    return this.threads.snapshot()[0] ?? await this.newThread("New thread");
  }
  async disable(reason = "bot_disabled") {
    const before = this.config;
    if (!before?.enabled) return;
    const config = { ...before, enabled: false, configGeneration: before.configGeneration + 1 };
    this.store.transaction(() => {
      this.store.setBotConfig(config);
      this.store.revokeBotAgents(config.hostId);
      this.store.pauseBotSchedules(reason);
    });
    await this.activate(config);
  }
  async removed(hostId: string) {
    if (this.config?.hostId === hostId) await this.disable("bot_host_removed");
    await this.dispatcher.removed(hostId);
  }
  patch(input: Partial<BotLaunch>) {
    const config = this.enabled();
    this.config = { ...config, ...input, configGeneration: config.configGeneration + 1 };
    this.store.setBotConfig(this.config);
    this.hosts.syncBotConfig(this.config);
    this.compactor.configure(this.config);
    this.scheduler.configure(this.config);
    this.dispatcher.configure(this.config);
    const ready = this.bridge.configure(this.config);
    this.changed();
    return ready;
  }
  async repair() {
    const config = this.enabled();
    const repo = this.repo();
    await resolveBotHome(this.driver(config.hostId), config.botCwd, "repair");
    await repo.seed();
    this.current(config);
    await this.sync(repo, config);
    this.current(config);
    this.store.revokeBotAgents(config.hostId);
    await this.patch({});
  }
  async sync(repo = this.repo(), config = this.enabled()) {
    const before = this.config;
    let projectId: string | undefined;
    const sources = await Promise.all(this.store.hosts().map(async ({ id: hostId, label }): Promise<ProjectSource> => {
      const offline = { hostId, label, projects: null };
      if (this.hosts.state(hostId) !== "connected") return offline;
      try {
        const { projects } = await this.hosts.get(hostId).api.projects.list();
        return { hostId, label, projects: projects.flatMap(p => {
          if (hostId === config.hostId && (p.projectId === config.projectId || normalizeBotPath(p.projectRootPath) === normalizeBotPath(config.botCwd))) {
            projectId = p.projectId;
            return [];
          }
          return [{ projectId: p.projectId, name: p.projectCustomName || p.projectDisplayName, path: p.projectRootPath }];
        }) };
      } catch { return offline; }
    }));
    this.current(before);
    if (projectId && projectId !== config.projectId) {
      config.projectId = projectId;
      // Onboarding persists and activates its candidate only after seeding and sync succeed.
      if (config === before) {
        this.store.setBotConfig(config);
        this.hosts.syncBotConfig(config);
        this.changed();
      }
    }
    await repo.sync(sources);
  }
  private launch(config: BotConfig, initialPrompt?: string, schedule?: BotSchedule) {
    const provider = schedule?.provider ?? config.provider;
    const defaults = provider === config.provider ? config : undefined;
    const model = schedule?.model ?? defaults?.model, modeId = schedule?.modeId ?? defaults?.modeId;
    const thinkingOptionId = schedule?.thinkingOptionId ?? defaults?.thinkingOptionId, providerOptions = defaults?.providerOptions;
    const agentId = randomUUID();
    const cookie = randomBytes(32).toString("hex");
    const agent = { agentId, provider, model, modeId, thinkingOptionId, providerOptions: providerOptions ?? {}, cwd: config.botCwd,
      metadata: schedule?.targetMode === "dedicated" ? { ...metadata, botScheduleId: schedule.id } : metadata,
      systemPrompt: buildBotSystemPrompt(config), env: { LITEPASEO_BOT_COOKIE: cookie }, initialPrompt };
    return { agent, cookie };
  }
  async newThread(title = "New thread", prompt?: string, options: {
    attachments?: ForkContextAttachment[]; folderId?: string | null; scheduled?: { schedule: BotSchedule; runId: string; messageId: string };
  } = {}) {
    const { attachments, scheduled } = options;
    const config = this.enabled();
    const { hostId, botCwd } = config;
    const folderId = options.folderId ?? null;
    if (folderId !== null) {
      const folder = this.store.botFolder(folderId);
      if (!folder || folder.hostId !== hostId) throw new HttpError(404, "Bot folder not found.");
    }
    const workspaceId = `wks_${randomBytes(8).toString("hex")}`;
    const { agent, cookie } = this.launch(config, prompt, scheduled?.schedule);
    const scheduleId = scheduled?.schedule.targetMode === "dedicated" ? scheduled.schedule.id : null;
    const driver = this.driver(hostId);
    // Persist the creation identity before the RPC. An uncertain outcome must never enroll a different agent.
    const creationKey = `bot-creation:${workspaceId}`;
    if (scheduled) this.store.bindBotScheduleRun(scheduled.runId, workspaceId, agent.agentId);
    this.store.setSetting(creationKey, agent.agentId);
    let thread: BotThread;
    try {
      const result = await driver.createWorkspace({ workspaceId, idempotencyKey: agent.agentId, background: true, title, metadata: agent.metadata,
        source: { kind: "directory", path: botCwd }, agent: { ...agent, attachments, clientMessageId: scheduled?.messageId } });
      this.current(config);
      if (result.error || result.workspace?.id !== workspaceId || result.agent?.id !== agent.agentId)
        throw new HttpError(409, result.error || "Bot thread creation failed.");
      const now = Date.now();
      const verifiedFolderId = folderId && this.store.botFolder(folderId)?.hostId === hostId ? folderId : null;
      thread = { workspaceId, hostId, title, scheduleId, folderId: verifiedFolderId, pinned: false, createdAt: now, updatedAt: now, archivedAt: null, deletedAt: null };
      this.store.transaction(() => {
        config.projectId = result.workspace!.projectId;
        this.store.setBotConfig(config);
        this.store.saveBotThread(thread);
        if (scheduleId) this.store.saveBotSchedule({ ...this.store.botSchedule(scheduleId)!, targetWorkspaceId: workspaceId, updatedAt: now });
        this.store.enrollBotAgent(hostId, workspaceId, agent.agentId, cookie);
      });
    } finally {
      if (!this.disposed) this.store.setSetting(creationKey, null);
    }
    this.hosts.syncBotConfig(config);
    this.hosts.registerBotThread(workspaceId);
    thread = this.publishThread(thread);
    this.changed();
    return thread;
  }
  private thread(id: string, archived = false) {
    const config = this.enabled();
    const thread = this.store.botThread(id);
    if (!thread || thread.hostId !== config.hostId || thread.deletedAt || !!thread.archivedAt !== archived)
      throw new HttpError(404, "Bot thread not found.");
    return thread;
  }
  workspaceDriver(workspaceId?: string) {
    return this.driver(workspaceId === undefined ? this.enabled().hostId : this.thread(workspaceId).hostId);
  }
  async addAgent(workspaceId: string, initialPrompt?: string) {
    const config = this.enabled();
    const { hostId } = this.thread(workspaceId);
    const { agent, cookie } = this.launch(config, initialPrompt);
    const created = await this.driver(hostId).createAgent({ ...agent, workspaceId, idempotencyKey: agent.agentId });
    this.current(config);
    if (created.id !== agent.agentId) throw new HttpError(409, "Unexpected Bot agent identity.");
    this.store.enrollBotAgent(hostId, workspaceId, agent.agentId, cookie);
    return { id: created.id, key: `${hostId}:${created.id}` };
  }
  async update(id: string, action: { title: string } | { pinned: boolean } | "archive" | "delete" | "restore",
    options: { scheduleAction?: "pause" | "retarget"; retargetWorkspaceId?: string } = {}) {
    const config = this.enabled();
    const t = this.thread(id, action === "restore");
    const archivedAt = t.archivedAt;
    const driver = this.driver(t.hostId);
    if (action === "restore") {
      await driver.restoreWorkspace(id);
      t.archivedAt = null;
    } else if (action === "archive" || action === "delete") {
      if (!options.scheduleAction && this.store.boundBotSchedules(id).length)
        throw new HttpError(409, "Pause or retarget the active schedules before removing this thread.");
      const retarget = options.scheduleAction === "retarget" && options.retargetWorkspaceId;
      if (retarget === id) throw new HttpError(409, "Choose a different active Bot thread.");
      if (options.scheduleAction === "retarget") this.scheduler.checkTarget(options.retargetWorkspaceId ?? null);
      const result = retarget ? await this.exclusive(retarget, () => driver.archiveWorkspace(id)) : await driver.archiveWorkspace(id);
      if (result.canceled || result.error) throw new HttpError(409, result.error || "Archive canceled.");
      t.archivedAt = this.store.botArchiveTime(t.hostId, id);
      if (action === "delete") t.deletedAt = t.archivedAt;
    } else if ("title" in action) {
      await driver.setWorkspaceTitle(id, action.title);
      t.title = action.title;
    } else {
      if (driver.getLastServerInfoMessage()?.features?.workspacePinning) await driver.setWorkspacePinned(id, action.pinned);
      t.pinned = action.pinned;
    }
    this.current(config);
    t.updatedAt = Date.now();
    const changedSchedules: string[] = [];
    this.store.transaction(() => {
      const latest = this.store.botThread(id);
      const currentFolderId = latest?.folderId ?? null;
      t.folderId = currentFolderId && this.store.botFolder(currentFolderId)?.hostId === t.hostId ? currentFolderId : null;
      this.store.saveBotThread(t);
      if (t.archivedAt) {
        for (const schedule of this.store.boundBotSchedules(id)) {
          const retarget = options.scheduleAction === "retarget" && options.retargetWorkspaceId;
          this.store.saveBotSchedule(retarget ? { ...schedule, targetWorkspaceId: retarget, updatedAt: t.updatedAt }
            : { ...schedule, status: "paused", nextRunAt: null, updatedAt: t.updatedAt });
          changedSchedules.push(schedule.id);
        }
        const owner = t.scheduleId && this.store.botSchedule(t.scheduleId);
        if (owner && owner.targetMode === "dedicated" && owner.targetWorkspaceId === id) {
          this.store.saveBotSchedule({ ...owner, targetWorkspaceId: null, updatedAt: t.updatedAt });
          changedSchedules.push(owner.id);
        }
        this.store.revokeBotAgents(t.hostId, id, t.archivedAt);
        this.dispatcher.detach(t.hostId, id);
      }
      else if (action === "restore" && archivedAt !== null) this.store.restoreBotAgents(t.hostId, id, archivedAt);
    });
    for (const schedule of changedSchedules) this.scheduler.refresh(schedule);
    if (t.archivedAt) this.threads.delete(id);
    const result = t.archivedAt ? t : this.publishThread(t);
    this.changed();
    return result;
  }
  createFolder(rawName: string): BotFolder {
    const { hostId } = this.enabled();
    const name = rawName.trim();
    if (!name) throw new HttpError(400, "Folder name is required.");
    const existing = this.store.botFolders(hostId);
    if (existing.some(f => f.name.toLowerCase() === name.toLowerCase()))
      throw new HttpError(409, `Folder “${name}” already exists.`);
    const now = Date.now();
    const sortOrder = existing.reduce((max, f) => Math.max(max, f.sortOrder), -1) + 1;
    const folder: BotFolder = { id: `fld_${randomBytes(8).toString("hex")}`, hostId, name, sortOrder, createdAt: now, updatedAt: now };
    this.store.saveBotFolder(folder);
    this.folders.set(folder.id, folder);
    this.changed();
    return folder;
  }
  updateFolder(id: string, patch: { name?: string; sortOrder?: number }): BotFolder {
    const { hostId } = this.enabled();
    const folder = this.store.botFolder(id);
    if (!folder || folder.hostId !== hostId) throw new HttpError(404, "Bot folder not found.");
    const nextName = patch.name !== undefined ? patch.name.trim() : folder.name;
    if (!nextName) throw new HttpError(400, "Folder name is required.");
    if (nextName.toLowerCase() !== folder.name.toLowerCase()) {
      const existing = this.store.botFolders(hostId);
      if (existing.some(f => f.id !== id && f.name.toLowerCase() === nextName.toLowerCase()))
        throw new HttpError(409, `Folder “${nextName}” already exists.`);
    }
    const updated: BotFolder = {
      ...folder,
      name: nextName,
      sortOrder: patch.sortOrder ?? folder.sortOrder,
      updatedAt: Date.now(),
    };
    this.store.saveBotFolder(updated);
    this.folders.set(updated.id, updated);
    this.changed();
    return updated;
  }
  deleteFolder(id: string) {
    const { hostId } = this.enabled();
    const folder = this.store.botFolder(id);
    if (!folder || folder.hostId !== hostId) throw new HttpError(404, "Bot folder not found.");
    const affected = this.store.deleteBotFolder(hostId, id);
    this.folders.delete(id);
    for (const t of affected) {
      if (!t.archivedAt && !t.deletedAt) this.publishThread(t);
    }
    this.changed();
    return { ok: true };
  }
  reorderFolders(ids: readonly string[]): BotFolder[] {
    const { hostId } = this.enabled();
    const updated = this.store.reorderBotFolders(hostId, ids, Date.now());
    for (const folder of updated) this.folders.set(folder.id, folder);
    this.changed();
    return updated;
  }
  moveThreadToFolder(workspaceId: string, folderId: string | null): BotThread {
    const { hostId } = this.enabled();
    const t = this.thread(workspaceId);
    if (folderId !== null) {
      const folder = this.store.botFolder(folderId);
      if (!folder || folder.hostId !== hostId) throw new HttpError(404, "Bot folder not found.");
    }
    if ((t.folderId ?? null) === folderId) return this.threads.get(workspaceId) ?? t;
    const updated: BotThread = { ...t, folderId, updatedAt: Date.now() };
    this.store.saveBotThread(updated);
    const published = this.publishThread(updated);
    this.changed();
    return published;
  }
}
