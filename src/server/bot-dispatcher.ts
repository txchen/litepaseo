import { randomUUID } from "node:crypto";
import { dispatchWakeup } from "../shared/dispatch-protocol.ts";
import { stripLocalAttachmentImages } from "../shared/dispatch-report.ts";
import type { AgentSummary, BotConfig, BotDispatch, BotDispatchEvent, CheckInReason, DispatchAttempt, DispatchSnapshot, MessageDeliveryMode, TimelineCursor } from "../shared/wire.ts";
export { stripLocalAttachmentImages };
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
const busy = (a: AgentSummary) => a.turnActive || ["running", "waiting", "needs_input"].includes(a.state);
const turnActive = (a: AgentSummary) => a.state !== "failed" && a.status !== "error" && busy(a);
const failed = (error: unknown) => logEvent("bot_dispatch_failed", { message: String(error).slice(0, 300) });

type Settlement = { row: DispatchRow; outcome: DispatchAttempt["outcome"]; text: string; assistant?: string; checkInReason?: CheckInReason };
type CheckIn = {
  intervalMs: number;
  nextAt: number;
  healthySkips?: number;
  lastHealthyAt?: number;
  lastWakeAt?: number;
  contextAlertedAt?: number;
  lastErrorSeen?: string | null;
  lastNeedsInputAt?: number;
};
const checkInPrefix = "bot-checkin:";
const validInterval = (ms: number) => Number.isSafeInteger(ms) && ms >= 300_000 && ms <= 21_600_000;
const CONTEXT_ALERT_RATIO = 0.7;
const MIN_STALL_MS = 5 * 60_000;
const MAX_STALL_MS = 15 * 60_000;
const MIN_HEALTHY_CEILING_MS = 60 * 60_000;
const MAX_HEALTHY_CEILING_MS = 2 * 60 * 60_000;
const MAX_URGENT_COOLDOWN_MS = 5 * 60_000;

export function checkInInterval(value: string) {
  const match = /^([1-9]\d*)([mh])$/.exec(value);
  const ms = match && Number(match[1]) * (match[2] === "m" ? 60_000 : 3_600_000);
  if (!ms || !validInterval(ms)) throw new Error("Expected --check-in between 5m and 6h, e.g. 15m or 2h");
  return ms;
}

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
  const { text, omitted } = stripLocalAttachmentImages(lines.join("\n"));
  const body = text || (omitted ? `[${omitted} local image attachment${omitted === 1 ? "" : "s"} omitted]` : "");
  return { text: excerpt(body), closed: i < entries.length };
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
  private readonly checkIns = new Map<string, CheckIn>();
  private readonly checkingIn = new Set<string>();
  private checkInTimer?: ReturnType<typeof setInterval>;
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
    clearInterval(this.checkInTimer);
    for (const stop of this.stops) stop();
  }
  configure(config?: BotConfig) {
    this.config = config?.enabled ? config : undefined;
    this.ready.clear();
    this.reconcileHosts.clear();
    for (const d of this.views.snapshot()) this.drop(d.id);
    this.restoreCheckIns();
    if (!this.config) return;
    for (const d of this.store.dispatches({ botHostId: this.config.hostId })) this.publish(d);
    this.connections();
  }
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
  }
  runInOrigin<T>(workspaceId: string, fn: () => Promise<T>) {
    return this.origins.run(workspaceId, fn);
  }
  view(row: DispatchRow): BotDispatch { return this.views.get(row.id) ?? this.toView(row); }
  private toView(row: DispatchRow): BotDispatch {
    const { callbackMessageId: _message, callbackPayload: _payload, ...d } = row;
    const a = this.hosts.agents.get(agentKey(d)), w = this.hosts.workspaces.get(workspaceKey(d));
    const lastHealthyAt = this.checkIns.get(row.id)?.lastHealthyAt;
    return { ...d, connected: !!this.hosts.syncedGeneration(d.targetHostId), state: a?.state,
      hostLabel: this.label(d.targetHostId), platform: this.platform(d.targetHostId) ?? platformFromPath(w?.directory ?? a?.cwd),
      workspaceTitle: w?.name, branch: w?.branch, diffStat: w?.diffStat, pullRequest: w?.pullRequest,
      ...(lastHealthyAt ? { lastHealthyCheckAt: lastHealthyAt } : {}) };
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
  }
  private label(id: string) { return this.hosts.label(id) || this.store.hosts().find(h => h.id === id)?.label || id; }
  private attempt(origin: Origin, target: Target, triggerMessageId: string, notifyOnFinish: boolean, baselineActivityAt: number): DispatchAttempt {
    return { ...origin, ...target, id: randomUUID(), triggerMessageId, baselineActivityAt, notifyOnFinish, outcome: "running",
      createdAt: Date.now(), settledAt: null, callbackStatus: "none", lastError: null };
  }
  private activeOrigin(d: DispatchAttempt) {
    if (this.config?.hostId !== d.botHostId || d.callbackStatus === "detached") return false;
    const thread = this.store.botThread(d.botWorkspaceId);
    return thread?.hostId === d.botHostId && !thread.archivedAt && !thread.deletedAt;
  }
  private restoreCheckIns() {
    this.checkIns.clear();
    for (const [key, value] of this.store.settingsWithPrefix(checkInPrefix)) {
      const id = key.slice(checkInPrefix.length), d = this.store.dispatch(id);
      let state: CheckIn | undefined;
      try { state = JSON.parse(value); } catch { /* Prune invalid state along with stale dispatches. */ }
      if (state && validInterval(state.intervalMs) && Number.isSafeInteger(state.nextAt) && d && active(d) && this.activeOrigin(d))
        this.checkIns.set(id, state);
      else this.store.setSetting(key, null);
    }
    this.updateCheckInTimer();
  }
  private updateCheckInTimer() {
    if (!this.checkIns.size) {
      clearInterval(this.checkInTimer);
      this.checkInTimer = undefined;
    } else if (!this.checkInTimer) {
      this.checkInTimer = setInterval(() => {
        const now = Date.now(), woken = new Set<string>();
        for (const [id, state] of this.checkIns) void this.checkIn(id, state, now, woken).catch(failed);
      }, 15_000);
      this.checkInTimer.unref();
    }
  }
  private cancelCheckIn(id: string) {
    this.checkingIn.delete(id);
    if (!this.checkIns.delete(id)) return;
    this.store.setSetting(checkInPrefix + id, null);
    this.updateCheckInTimer();
  }
  private async lastTargetProgressAt(hostId: string, target: AgentSummary): Promise<number> {
    let entryTs = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const page = await Promise.race([
        this.hosts.get(hostId).driver.fetchAgentTimeline(target.id, {
          direction: "tail", projection: "projected", wholeTurns: false, limit: 1,
        }),
        new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 5000); timer.unref(); }),
      ]);
      const ts = page?.entries?.at(-1)?.timestamp;
      if (ts) entryTs = Date.parse(ts) || 0;
    } catch {
      /* Fall back to turnStartedAt / activityAt if the timeline tail cannot be read. */
    } finally {
      clearTimeout(timer);
    }
    return Math.max(entryTs, target.turnStartedAt ?? 0, target.activityAt);
  }
  private evaluateFastCheckIn(d: DispatchRow, state: CheckIn, now: number):
    | { action: "none" }
    | { action: "probe"; target: AgentSummary }
    | { action: "wake"; reason: CheckInReason; targetError?: string | null } {
    const connected = !!this.hosts.syncedGeneration(d.targetHostId);
    const target = connected ? this.hosts.agents.get(agentKey(d)) : undefined;
    const urgentCooldownMs = Math.min(state.intervalMs, MAX_URGENT_COOLDOWN_MS);
    const sinceLastWake = state.lastWakeAt ? now - state.lastWakeAt : Infinity;
    const contextHigh = !!(target?.contextMax && target.contextMax > 0 && target.contextUsed != null
      && target.contextUsed / target.contextMax >= CONTEXT_ALERT_RATIO);
    const needsInput = !!(target && (target.state === "needs_input" || target.pendingPermissions.length > 0));

    // Urgent worker anomalies wake the coordinator immediately (subject to cooldown), even before nextAt.
    if (sinceLastWake >= urgentCooldownMs && connected && target) {
      if (target.lastError && target.lastError !== state.lastErrorSeen) {
        return { action: "wake", reason: "error", targetError: target.lastError };
      }
      if (needsInput && (!state.lastNeedsInputAt || now - state.lastNeedsInputAt >= state.intervalMs)) {
        return { action: "wake", reason: "needs_input" };
      }
      if (contextHigh && !state.contextAlertedAt) {
        return { action: "wake", reason: "context_high" };
      }
    }

    if (state.nextAt > now) return { action: "none" };
    if (!connected) return { action: "wake", reason: "offline" };
    if (!target) return { action: "wake", reason: "stalled" };
    if (target.lastError && (!turnActive(target) || target.lastError !== state.lastErrorSeen)) {
      return { action: "wake", reason: "error", targetError: target.lastError };
    }
    if (needsInput) return { action: "wake", reason: "needs_input" };
    if (contextHigh) return { action: "wake", reason: "context_high" };
    if (!turnActive(target)) return { action: "wake", reason: "stalled" };
    return { action: "probe", target };
  }
  private async checkIn(id: string, state: CheckIn, now: number, woken: Set<string>) {
    if (this.checkingIn.has(id)) return;
    const d = this.store.dispatch(id);
    if (!d || !active(d) || !this.activeOrigin(d)) { this.cancelCheckIn(id); return; }
    const fast = this.evaluateFastCheckIn(d, state, now);
    if (fast.action === "none") return;

    if (!this.hosts.syncedGeneration(d.botHostId) || !this.hosts.botWorkspaces.get(`${d.botHostId}:${d.botWorkspaceId}`)) return;
    const botKey = `${d.botHostId}:${d.botAgentId}`;
    const initialBot = this.hosts.botAgents.get(botKey);
    if (!initialBot || initialBot.workspaceId !== d.botWorkspaceId || busy(initialBot) || woken.has(botKey)) return;

    let reason: CheckInReason;
    let targetError: string | null | undefined;
    if (fast.action === "probe") {
      this.checkingIn.add(id);
      try {
        const lastProgressAt = await this.lastTargetProgressAt(d.targetHostId, fast.target);
        if (this.disposed || this.checkIns.get(id) !== state) return;
        const fresh = this.store.dispatch(id);
        if (!fresh || !active(fresh) || !this.activeOrigin(fresh)) { this.cancelCheckIn(id); return; }
        const probeNow = Date.now();
        const stallMs = Math.min(Math.max(state.intervalMs, MIN_STALL_MS), MAX_STALL_MS);
        const maxHealthySilenceMs = Math.min(Math.max(state.intervalMs * 4, MIN_HEALTHY_CEILING_MS), MAX_HEALTHY_CEILING_MS);
        if (probeNow - lastProgressAt >= stallMs) {
          reason = "stalled";
        } else if (probeNow - (state.lastWakeAt ?? fresh.createdAt) >= maxHealthySilenceMs) {
          reason = "periodic";
        } else {
          // Worker produced recent timeline progress with no errors, permissions, or context pressure: silent skip.
          const { contextAlertedAt: _ctx, lastErrorSeen: _err, ...base } = state;
          const next: CheckIn = {
            ...base,
            ...(fast.target.lastError ? { lastErrorSeen: fast.target.lastError } : {}),
            nextAt: probeNow + state.intervalMs,
            lastHealthyAt: probeNow,
            healthySkips: (state.healthySkips ?? 0) + 1,
          };
          this.checkIns.set(id, next);
          this.store.setSetting(checkInPrefix + id, JSON.stringify(next));
          this.refresh([id]);
          return;
        }
      } finally {
        this.checkingIn.delete(id);
      }
    } else {
      reason = fast.reason;
      targetError = fast.targetError;
    }

    if (woken.has(botKey)) return;
    woken.add(botKey);
    return this.origins.run(d.botWorkspaceId, async () => {
      if (this.disposed) return;
      const liveState = this.checkIns.get(id);
      if (!liveState || liveState !== state) return;
      const latest = this.store.dispatch(id);
      if (!latest || !active(latest) || !this.activeOrigin(latest)) return this.cancelCheckIn(id);
      if (!this.hosts.syncedGeneration(latest.botHostId) || !this.hosts.botWorkspaces.get(`${latest.botHostId}:${latest.botWorkspaceId}`)) return;
      const bot = this.hosts.botAgents.get(botKey);
      if (!bot || bot.workspaceId !== latest.botWorkspaceId || busy(bot)) return;
      const wakeNow = Date.now();
      const eventId = randomUUID(), messageId = randomUUID(), nextAt = wakeNow + liveState.intervalMs;
      const baseState: CheckIn = reason === "periodic"
        ? (() => {
            const { contextAlertedAt: _ctx, lastErrorSeen: _err, ...rest } = liveState;
            const liveTarget = this.hosts.agents.get(agentKey(latest));
            return { ...rest, ...(liveTarget?.lastError ? { lastErrorSeen: liveTarget.lastError } : {}) };
          })()
        : liveState;
      const next: CheckIn = {
        ...baseState,
        nextAt,
        lastWakeAt: wakeNow,
        healthySkips: 0,
        ...(reason === "periodic" ? { lastHealthyAt: wakeNow } : {}),
        ...(reason === "context_high" ? { contextAlertedAt: wakeNow } : {}),
        ...(reason === "error" ? { lastErrorSeen: targetError ?? null } : {}),
        ...(reason === "needs_input" ? { lastNeedsInputAt: wakeNow } : {}),
      };
      this.store.transaction(() => {
        this.store.setSetting(checkInPrefix + id, JSON.stringify(next));
        this.recordEvent(eventId, messageId, "check_in", [{ row: latest, outcome: latest.outcome, text: "", checkInReason: reason }], wakeNow);
      });
      this.checkIns.set(id, next);
      if (reason === "periodic") this.refresh([id]);
      await this.hosts.get(latest.botHostId).driver.sendAgentMessage(latest.botAgentId, dispatchWakeup(eventId),
        { messageId, activeTurnBehavior: "queue" });
    });
  }
  async created(origin: Origin, target: Target, trigger: string, notify: boolean, intervalMs?: number) {
    const d = this.attempt(origin, target, trigger, notify, 0);
    if (intervalMs && this.activeOrigin(d)) {
      const state = { intervalMs, nextAt: d.createdAt + intervalMs };
      this.store.transaction(() => {
        this.store.insertDispatch(d);
        this.store.setSetting(checkInPrefix + d.id, JSON.stringify(state));
      });
      this.checkIns.set(d.id, state);
      this.updateCheckInTimer();
    } else this.store.insertDispatch(d);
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
        if (current() && (!record || record.agent.archivedAt))
          this.settle(rows.map(row => ({ row, outcome: "archived", text: "Target archived." })));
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
      const settled: Settlement[] = [];
      for (const row of rows) {
        const res = report(entries, row);
        if (!res?.closed && live && (turnActive(live) || live.activityAt !== a.activityAt)) continue;
        if (!res && queued.some(m => m.id === row.triggerMessageId)) continue;
        if (error) {
          const text = a.lastError || res?.text || "Target failed.";
          settled.push({ row, outcome: "failed", text, assistant: res?.text && res.text !== text ? excerpt(res.text, 1000) : undefined });
        } else if (res) settled.push({ row, outcome: "completed", text: res.text || "No assistant text." });
        else if (a.activityAt > row.baselineActivityAt && (row.outcome !== "queued" || entries.length >= 600))
          settled.push({ row, outcome: "uncertain", text: "Turn could not be confirmed; inspect workspace directly." });
      }
      this.settle(settled);
    });
  }
  private recordEvent(id: string, messageId: string, kind: BotDispatchEvent["kind"], group: Settlement[], createdAt: number) {
    const { botHostId, botWorkspaceId, botAgentId } = group[0].row;
    const budget = Math.max(300, Math.floor(6000 / group.length));
    const attempts = group.map(({ row, outcome, text, assistant, checkInReason }): DispatchSnapshot => {
      const view = this.toView(row), pr = view.pullRequest;
      return {
        dispatchId: row.id, targetHostId: row.targetHostId, targetHostLabel: excerpt(view.hostLabel, 256),
        targetPlatform: view.platform && excerpt(view.platform, 64), targetProject: excerpt(row.targetProject, 512),
        targetWorkspaceId: row.targetWorkspaceId, targetAgentId: row.targetAgentId, title: excerpt(row.title, 512), outcome,
        branch: view.branch ? excerpt(view.branch, 512) : null, diffStat: view.diffStat ?? null,
        pr: pr ? { number: pr.number, state: excerpt(pr.state, 64), checksStatus: pr.checksStatus && excerpt(pr.checksStatus, 128) } : null,
        elapsedMs: Math.max(0, createdAt - row.createdAt),
        ...(checkInReason ? { checkInReason } : {}),
        reportExcerpt: excerpt(assistant ? `${text}\n${assistant}` : text, budget),
      };
    });
    this.store.insertDispatchEvent({ id, botId: "default", botHostId, botWorkspaceId, botAgentId, kind, messageId, createdAt, attempts });
  }
  private settle(batch: Settlement[]) {
    if (!batch.length) return;
    // One inspection is oldest first for a single target. Only the last notifying row per origin owns a callback.
    const groups = new Map<string, Settlement[]>();
    for (const entry of batch) {
      const d = entry.row;
      if (!d.notifyOnFinish || d.callbackStatus === "detached") continue;
      const key = JSON.stringify([d.botHostId, d.botWorkspaceId, d.botAgentId]);
      let group = groups.get(key);
      if (!group) groups.set(key, group = []);
      group.push(entry);
    }
    const ids = new Set(batch.map(({ row }) => row.id));
    const callbacks = new Map<DispatchRow, { id: string; group: Settlement[] }>();
    for (const group of groups.values()) callbacks.set(group.at(-1)!.row, { id: randomUUID(), group });
    const settledAt = Date.now();
    this.store.transaction(() => {
      for (const { row, outcome, text } of batch) {
        const callback = callbacks.get(row);
        const messageId = this.store.settleDispatch(row.id, outcome, outcome === "completed" ? null : text.slice(0, 300),
          callback ? dispatchWakeup(callback.id) : null, settledAt);
        if (callback && messageId) this.recordEvent(callback.id, messageId, "update", callback.group, settledAt);
        this.cancelCheckIn(row.id);
      }
    });
    this.refresh(ids);
    for (const row of callbacks.keys()) void this.deliver(row).catch(failed);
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
    const ids = this.views.snapshot().filter(d => d.botHostId === host && (!workspace || d.botWorkspaceId === workspace)).map(d => d.id);
    for (const id of ids) this.cancelCheckIn(id);
    this.refresh(ids);
  }
  async removed(host: string) {
    this.detach(host);
    const keys = new Set(this.store.dispatches({ targetHostId: host, activeOnly: true }).map(d => d.targetAgentId));
    await Promise.all([...keys].map(id => this.targets.run(`${host}:${id}`, async () => {
      if (this.disposed) return;
      const rows = this.store.dispatches({ targetHostId: host, targetAgentId: id, activeOnly: true }).reverse();
      this.settle(rows.map(row => ({ row, outcome: "host_removed", text: "Target host removed." })));
    })));
  }
}
