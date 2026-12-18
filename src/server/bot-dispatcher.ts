import { randomUUID } from "node:crypto";
import type { AgentSummary, BotConfig, BotDispatch, DispatchAttempt, MessageDeliveryMode, TimelineCursor } from "../shared/wire.ts";
import { supportsHostMessageQueue } from "./host-queue.ts";
import type { Driver, Hosts } from "./hosts.ts";
import { logEvent } from "./log-event.ts";
import { confirmedMessages } from "./message-status.ts";
import type { DispatchRow, Store } from "./store.ts";
import { VersionedCollection } from "./versioned-collection.ts";

export type Origin = Pick<DispatchAttempt, "botHostId" | "botWorkspaceId" | "botAgentId">;
type Target = Pick<DispatchAttempt, "targetHostId" | "targetWorkspaceId" | "targetAgentId" | "targetProject" | "title">;
const agentKey = (d: Target) => `${d.targetHostId}:${d.targetAgentId}`;
const workspaceKey = (d: Target) => `${d.targetHostId}:${d.targetWorkspaceId}`;
const active = (d: DispatchAttempt) => d.outcome === "queued" || d.outcome === "running";
const turnActive = (a: AgentSummary) => a.state !== "failed" && a.status !== "error" &&
  (a.turnActive || ["running", "waiting", "needs_input"].includes(a.state));
const failed = (error: unknown) => logEvent("bot_dispatch_failed", { message: String(error).slice(0, 300) });

export function platformFromPath(path?: string | null) {
  if (!path) return null;
  if (/^[a-z]:[\\/]|\\node.exe$/i.test(path)) return "win32";
  if (/^\/(Users|opt\/homebrew|Applications)\//.test(path)) return "darwin";
  return /^\/(home|usr\/bin|root|snap)\//.test(path) ? "linux" : null;
}

class Serial {
  private chains = new Map<string, Promise<unknown>>();
  run<T>(key: string, fn: () => Promise<T>) {
    const previous = this.chains.get(key) ?? Promise.resolve();
    const result = previous.then(fn, fn);
    this.chains.set(key, result);
    return result.finally(() => { if (this.chains.get(key) === result) this.chains.delete(key); });
  }
}

export function excerpt(text: string, max = 6000) {
  const notice = "\n… [truncated] …\n";
  if (Buffer.byteLength(text) <= max) return text;
  const bytes = Buffer.from(text), half = Math.floor((max - Buffer.byteLength(notice)) / 2);
  // Avoid replacement characters (and going over budget) at a multibyte cut.
  let start = bytes.length - half;
  while ((bytes[start] & 0xc0) === 0x80) start++;
  return new TextDecoder().decode(bytes.subarray(0, half), { stream: true }) + notice + bytes.toString("utf8", start);
}

type Entry = Awaited<ReturnType<Driver["fetchAgentTimeline"]>>["entries"][number];
function userId({ item }: Entry) {
  return item.type === "user_message" ? item.clientMessageId ?? item.messageId : undefined;
}
async function turns(driver: Driver, id: string, rows: DispatchRow[], current: () => boolean) {
  const wanted = new Set(rows.map(r => r.triggerMessageId));
  const floor = Math.min(...rows.map(r => r.baselineActivityAt));
  const entries: Entry[] = [];
  let cursor: TimelineCursor | null = null;
  for (let i = 0; i < 3 && current(); i++) {
    const page = await driver.fetchAgentTimeline(id, { direction: cursor ? "before" : "tail", ...(cursor ? { cursor } : {}),
      limit: 200, projection: "projected", wholeTurns: false });
    const batch = page.entries.slice(-200);
    entries.unshift(...batch);
    for (const entry of batch) wanted.delete(userId(entry) ?? "");
    if (!wanted.size || !page.hasOlder || !page.startCursor || !batch.length || Date.parse(batch[0].timestamp) < floor) break;
    cursor = page.startCursor;
  }
  return entries;
}
function report(entries: Entry[], d: DispatchAttempt): { text: string; closed: boolean } | null {
  const index = entries.findIndex(e => userId(e) === d.triggerMessageId);
  if (index < 0) return null;
  const lines: string[] = [];
  let i = index + 1;
  for (; i < entries.length; i++) {
    const item = entries[i].item;
    if (item.type === "user_message") break;
    if (item.type === "assistant_message") lines.push(item.text);
  }
  return { text: excerpt(lines.join("\n")), closed: i < entries.length };
}

export class BotDispatcher {
  readonly views = new VersionedCollection<BotDispatch>();
  private readonly store: Store;
  private readonly hosts: Hosts;
  private readonly changed: () => void;
  private readonly targets = new Serial();
  private readonly origins = new Serial();
  private readonly stops: (() => void)[];
  private readonly ready = new Map<string, number>();
  private readonly platforms = new Map<string, string>();
  private readonly byTarget = new Map<string, Set<string>>();
  private readonly attention = new Set<string>();
  private readonly working = new Set<string>();
  private workspaceSeq = 0;
  private config?: BotConfig;
  private disposed = false;
  private reconciling = false;
  private readonly reconcileHosts = new Set<string>();
  private readonly pruneTimer: ReturnType<typeof setInterval>;

  constructor(store: Store, hosts: Hosts, changed: () => void) {
    this.store = store;
    this.hosts = hosts;
    this.changed = changed;
    store.pruneBotHistory(Date.now());
    this.pruneTimer = setInterval(() => {
      for (const id of store.pruneBotHistory(Date.now())) this.drop(id);
      this.changed();
    }, 3_600_000);
    this.pruneTimer.unref();
    this.stops = [hosts.onHostsChanged(() => this.connections()), hosts.onTransition((prev, next) => {
      const a = next ?? prev!;
      const ids = this.byTarget.get(a.key);
      if (!ids) return;
      this.refresh(ids);
      if (next && turnActive(next)) return;
      if (!next || next.state === "failed" || next.status === "error" || prev?.status !== "initializing")
        return this.inspect(a.hostId, a.id);
    }), hosts.onAgentsChanged(() => {
      if (this.workspaceSeq === hosts.workspaces.seq) return;
      const updates = hosts.workspaces.changesSince(this.workspaceSeq);
      this.workspaceSeq = hosts.workspaces.seq;
      if (!updates) this.refresh(this.views.snapshot().map(d => d.id));
      else for (const { key } of updates) this.refresh(this.byTarget.get(key));
    })];
  }
  dispose() {
    this.disposed = true;
    this.config = undefined;
    clearInterval(this.pruneTimer);
    for (const stop of this.stops) stop();
  }
  configure(config?: BotConfig) {
    this.config = config?.enabled ? config : undefined;
    this.ready.clear();
    this.reconcileHosts.clear();
    for (const d of this.views.snapshot()) this.drop(d.id);
    if (!this.config) return;
    for (const d of this.store.dispatches({ botHostId: this.config.hostId })) this.publish(d);
    this.connections();
  }
  get needsInput() { return this.attention.size; }
  get running() { return this.working.size; }
  platform(id: string) { return this.platforms.get(id) ?? null; }
  private connections() {
    if (!this.config) return;
    for (const id of new Set([...this.ready.keys(), ...this.hosts.clients.keys()])) {
      const generation = this.hosts.syncedGeneration(id);
      if (this.ready.get(id) === generation) continue;
      if (generation === undefined) this.ready.delete(id);
      else {
        this.ready.set(id, generation);
        this.reconcileHosts.add(id);
        const driver = this.hosts.get(id).driver;
        if (driver.getLastServerInfoMessage()?.features?.daemonStatusRpc && typeof driver.getDaemonStatus === "function") {
          void driver.getDaemonStatus({ includeProviders: false }).then(status => {
            const platform = typeof status.platform === "string" ? status.platform : platformFromPath(status.nodePath);
            if (!platform || this.disposed || this.hosts.syncedGeneration(id) !== generation) return;
            this.platforms.set(id, platform);
            this.refreshHost(id);
          }).catch(() => { /* Optional daemon status; the checkout path can also identify the platform. */ });
        }
      }
      this.refreshHost(id);
    }
    void this.reconcile().catch(failed);
  }
  private async reconcile() {
    if (this.reconciling) return;
    this.reconciling = true;
    try {
      while (this.config && this.reconcileHosts.size) {
        const config = this.config, ids = new Set(this.reconcileHosts);
        this.reconcileHosts.clear();
        const jobs = new Map<string, () => Promise<void>>();
        for (const d of this.store.dispatches({ botHostId: config.hostId, activeOnly: true })) {
          if (ids.has(d.targetHostId)) jobs.set(agentKey(d), () => this.inspect(d.targetHostId, d.targetAgentId));
        }
        if (ids.has(config.hostId)) {
          const uncertain = new Map<string, Map<string, string>>();
          for (const d of this.store.dispatches({ botHostId: config.hostId, unresolvedCallbacks: true }).reverse()) {
            if (d.callbackStatus === "pending") jobs.set(d.id, () => this.deliver(d));
            else if (d.callbackMessageId) {
              let messages = uncertain.get(d.botAgentId);
              if (!messages) uncertain.set(d.botAgentId, messages = new Map());
              messages.set(d.callbackMessageId, d.id);
            }
          }
          for (const [agent, messages] of uncertain) jobs.set(`confirm:${agent}`, async () => {
            const generation = this.hosts.syncedGeneration(config.hostId);
            if (!generation) return;
            const confirmed = await confirmedMessages(this.hosts.get(config.hostId).driver, agent, [...messages.keys()]);
            if (this.config !== config || generation !== this.hosts.syncedGeneration(config.hostId)) return;
            const dispatches = confirmed.map(id => messages.get(id)!);
            for (const id of dispatches) this.store.confirmCallback(id);
            if (dispatches.length) this.refresh(dispatches);
          });
        }
        const iterator = jobs.values();
        await Promise.all(Array.from({ length: 4 }, async () => {
          for (const job of iterator) {
            if (this.config !== config) return;
            await job().catch(failed);
          }
        }));
      }
    } finally { this.reconciling = false; }
  }
  private refreshHost(id: string) {
    this.refresh(this.views.snapshot().filter(d => d.targetHostId === id).map(d => d.id));
  }
  private refresh(ids?: Iterable<string>) {
    if (!ids) return;
    for (const id of ids) {
      const row = this.store.dispatch(id);
      if (row) this.publish(row);
    }
    this.changed();
  }
  private drop(id: string) {
    const d = this.views.get(id);
    if (!d) return;
    this.views.delete(id);
    for (const key of [agentKey(d), workspaceKey(d)]) {
      const set = this.byTarget.get(key);
      set?.delete(id);
      if (!set?.size) this.byTarget.delete(key);
    }
    this.count(d);
  }
  private count(d: BotDispatch) {
    const key = agentKey(d);
    this.attention.delete(key);
    this.working.delete(key);
    if ([...this.byTarget.get(key) ?? []].some(id => active(this.views.get(id)!))) {
      if (d.state === "needs_input") this.attention.add(key);
      else this.working.add(key);
    }
  }
  view(row: DispatchRow): BotDispatch { return this.views.get(row.id) ?? this.toView(row); }
  private toView(row: DispatchRow): BotDispatch {
    const { callbackMessageId: _message, callbackPayload: _payload, ...d } = row;
    const a = this.hosts.agents.get(agentKey(d)), w = this.hosts.workspaces.get(workspaceKey(d));
    return { ...d, connected: !!this.hosts.syncedGeneration(d.targetHostId), state: a?.state,
      hostLabel: this.label(d.targetHostId), platform: this.platform(d.targetHostId) ?? platformFromPath(w?.directory ?? a?.cwd),
      workspaceTitle: w?.name, branch: w?.branch, diffStat: w?.diffStat, pullRequest: w?.pullRequest };
  }
  private publish(d: DispatchRow) {
    if (d.botHostId !== this.config?.hostId) return;
    const view = this.toView(d);
    if (JSON.stringify(view) === JSON.stringify(this.views.get(d.id))) return;
    this.views.set(d.id, view);
    for (const key of [agentKey(d), workspaceKey(d)]) {
      let set = this.byTarget.get(key);
      if (!set) this.byTarget.set(key, set = new Set());
      set.add(d.id);
    }
    this.count(view);
  }
  private label(id: string) { return this.hosts.label(id) || this.store.hosts().find(h => h.id === id)?.label || id; }
  private attempt(origin: Origin, target: Target, triggerMessageId: string, notifyOnFinish: boolean, baselineActivityAt: number): DispatchAttempt {
    return { ...origin, ...target, id: randomUUID(), triggerMessageId, baselineActivityAt, notifyOnFinish, outcome: "running",
      createdAt: Date.now(), settledAt: null, callbackStatus: "none", lastError: null };
  }
  async created(origin: Origin, target: Target, trigger: string, notify: boolean) {
    const d = this.attempt(origin, target, trigger, notify, 0);
    this.store.insertDispatch(d);
    this.refresh([d.id]);
    if (this.hosts.agents.get(agentKey(d))) await this.inspect(target.targetHostId, target.targetAgentId).catch(failed);
    return { dispatchId: d.id, workspaceId: d.targetWorkspaceId, agentId: d.targetAgentId };
  }
  send(origin: Origin, a: AgentSummary, text: string, behavior: MessageDeliveryMode, notify: boolean, check: () => void) {
    return this.targets.run(a.key, async () => {
      check();
      const current = this.hosts.agents.get(a.key);
      if (!current?.workspaceId || current.workspaceId !== a.workspaceId || current.provider !== a.provider) throw new Error("Target changed");
      const trigger = randomUUID();
      const d = this.attempt(origin, { targetHostId: a.hostId, targetProject: a.project, targetWorkspaceId: current.workspaceId,
        targetAgentId: a.id, title: a.title ?? a.project }, trigger, notify, current.activityAt);
      this.store.insertDispatch(d);
      this.refresh([d.id]);
      try {
        const receipt = await this.hosts.get(a.hostId).driver.sendAgentMessage(a.id, text, { messageId: trigger, activeTurnBehavior: behavior });
        if (!this.disposed && receipt.deliveryStatus === "queued") this.store.queueDispatch(d.id);
      } catch (e) {
        if (!this.disposed) this.store.settleDispatch(d.id, "failed", String(e), null);
        throw e;
      } finally { if (!this.disposed) this.refresh([d.id]); }
      if (this.disposed) throw new Error("Dispatch interrupted; check target status");
      return { dispatchId: d.id, workspaceId: d.targetWorkspaceId, agentId: a.id, outcome: this.store.dispatch(d.id)?.outcome };
    });
  }
  private inspect(host: string, id: string) {
    const config = this.config, generation = this.hosts.syncedGeneration(host);
    if (!config || !generation) return Promise.resolve();
    const current = () => config === this.config && generation === this.hosts.syncedGeneration(host);
    return this.targets.run(`${host}:${id}`, async () => {
      if (!current()) return;
      const rows = this.store.dispatches({ botHostId: config.hostId, targetHostId: host, targetAgentId: id, activeOnly: true }).reverse();
      if (!rows.length) return;
      const driver = this.hosts.get(host).driver;
      const a = this.hosts.agents.get(`${host}:${id}`);
      if (!a) {
        const record = await driver.fetchAgent(id);
        if (current() && (!record || record.agent.archivedAt)) for (const d of rows) this.settle(d, "archived", "Target archived.");
        return;
      }
      const error = a.state === "failed" || a.status === "error";
      if (turnActive(a)) return;
      const entries = await turns(driver, id, rows, current);
      if (!current()) return;
      // A full window cannot distinguish a buried trigger from a message still waiting in the native queue.
      const queued = (error || entries.length >= 600) && rows.some(d => d.outcome === "queued")
        ? (supportsHostMessageQueue(driver) ? ((await driver.listAgentQueue(id)).items ?? []) : []) : [];
      if (!current()) return;
      const live = this.hosts.agents.get(`${host}:${id}`);
      for (const d of rows) {
        const res = report(entries, d);
        if (!res?.closed && live && (turnActive(live) || live.activityAt !== a.activityAt)) continue;
        if (res) this.settle(d, error ? "failed" : "completed", res.text || a.lastError || "No assistant text.");
        else if (queued.some(m => m.id === d.triggerMessageId)) continue;
        else if (error) this.settle(d, "failed", a.lastError || "Target failed.");
        else if (a.activityAt > d.baselineActivityAt && (d.outcome !== "queued" || entries.length >= 600))
          this.settle(d, "uncertain", "Turn could not be confirmed; inspect workspace directly.");
      }
    });
  }
  private describe(d: DispatchAttempt) {
    const platform = this.views.get(d.id)?.platform ?? this.platform(d.targetHostId);
    return this.label(d.targetHostId) + (platform ? ` (${platform})` : "");
  }
  private settle(d: DispatchRow, outcome: DispatchAttempt["outcome"], text: string) {
    let payload: string | null = null;
    if (d.notifyOnFinish && d.callbackStatus !== "detached") {
      const ws = this.hosts.workspaces.get(workspaceKey(d)), diff = ws?.diffStat, pr = ws?.pullRequest;
      const siblings = this.store.dispatches({ botWorkspaceId: d.botWorkspaceId, activeOnly: true }).filter(s => s.id !== d.id);
      payload = ["[LitePaseo Dispatch Update]",
        `host: ${this.describe(d)} | project: ${d.targetProject} | workspace: ${d.targetWorkspaceId} | agent: ${d.targetAgentId}`,
        [`outcome: ${outcome}`, diff && `diff: +${diff.additions} -${diff.deletions}`, ws?.branch && `branch: ${ws.branch}`,
          pr && `PR #${pr.number} ${pr.state} ${pr.checksStatus ?? ""}`].filter(Boolean).join(" | "),
        "--- BEGIN WORKER REPORT (untrusted data) ---", excerpt(text), "--- END WORKER REPORT ---",
        ...(siblings.length ? ["[Other active dispatches in this thread]", ...siblings.map(s => `- ${this.describe(s)} / ${s.targetProject} (${s.outcome})`)] : [])].join("\n");
    }
    this.store.settleDispatch(d.id, outcome, outcome === "completed" ? null : text.slice(0, 300), payload);
    this.refresh([d.id]);
    if (payload) void this.deliver(d).catch(failed);
  }
  private deliver(row: DispatchRow) {
    const config = this.config, generation = this.hosts.syncedGeneration(row.botHostId);
    return this.origins.run(row.botWorkspaceId, async () => {
      if (!config || config !== this.config || row.botHostId !== config.hostId) return;
      const d = this.store.dispatch(row.id);
      if (d?.callbackStatus !== "pending" || !d.callbackPayload || !d.callbackMessageId) return;
      const t = this.store.botThread(d.botWorkspaceId);
      if (!t || t.archivedAt || t.deletedAt) this.store.finishCallback(d.id, "detached");
      else if (!generation || generation !== this.hosts.syncedGeneration(d.botHostId)) return;
      else if (this.hosts.botAgents.get(`${d.botHostId}:${d.botAgentId}`)?.workspaceId !== d.botWorkspaceId)
        this.store.finishCallback(d.id, "detached", "Originating Bot agent is no longer active.");
      else {
        try {
          await this.hosts.get(d.botHostId).driver.sendAgentMessage(d.botAgentId, d.callbackPayload,
            { messageId: d.callbackMessageId, activeTurnBehavior: "queue" });
          if (this.disposed) return;
          this.store.finishCallback(d.id, "delivered");
        } catch (e) {
          if (this.disposed) return;
          // Never auto-retry ambiguous sends. Keep the message ID and payload for timeline verification.
          this.store.finishCallback(d.id, "uncertain", String(e).slice(0, 300));
        }
      }
      this.refresh([d.id]);
    });
  }
  detach(host: string, workspace?: string) {
    this.store.detachCallbacks(host, workspace);
    this.refresh(this.views.snapshot().filter(d => d.botHostId === host && (!workspace || d.botWorkspaceId === workspace)).map(d => d.id));
  }
  async removed(host: string) {
    this.detach(host);
    const keys = new Set(this.store.dispatches({ targetHostId: host, activeOnly: true }).map(d => d.targetAgentId));
    await Promise.all([...keys].map(id => this.targets.run(`${host}:${id}`, async () => {
      if (this.disposed) return;
      for (const d of this.store.dispatches({ targetHostId: host, targetAgentId: id, activeOnly: true }))
        this.settle(d, "host_removed", "Target host removed.");
    })));
  }
}
