import { randomUUID } from "node:crypto";
import { getAgentWaitingOn } from "@getpaseo/protocol/agent-state-bucket";
import { z } from "zod";
import { scheduleAlert, type AgentSummary, type BotConfig, type BotSchedule, type BotScheduleRun, type TimelineCursor } from "../shared/wire.ts";
import { MISSED_RUN_GRACE_MS, nextBotRun } from "./bot-cron.ts";
import type { BotManager } from "./bot-manager.ts";
import { supportsHostMessageQueue } from "./host-queue.ts";
import type { Hosts } from "./hosts.ts";
import { logEvent } from "./log-event.ts";
import { HttpError } from "./route-context.ts";
import type { ServerSendQueue } from "./send-queue.ts";
import type { Store } from "./store.ts";
import { VersionedCollection } from "./versioned-collection.ts";

const STALE_RUN_MS = 12 * 3_600_000;
const name = z.string().trim().min(1).max(200);
const scheduleInput = z.object({
  name, cron: name, timezone: name.optional(), prompt: z.string().max(262144).refine(s => !!s.trim(), "Missing prompt"),
  targetMode: z.enum(["dedicated", "thread", "new"]).optional(), targetWorkspaceId: name.nullish(),
  provider: name.nullish(), model: z.string().trim().min(1).max(300).nullish(), thinkingOptionId: name.nullish(), modeId: name.nullish(),
  maxRuns: z.number().int().positive().nullish(), expiresAt: z.union([z.number().int().min(0).max(8640000000000000),
    z.iso.datetime({ offset: true }).transform(s => Date.parse(s))]).nullish(),
}).strict();
const busy = (a: AgentSummary) => a.turnActive || ["running", "waiting", "needs_input"].includes(a.state);
const exhausted = (s: BotSchedule, now: number) => (s.expiresAt !== null && now >= s.expiresAt) || (s.maxRuns !== null && s.runCount >= s.maxRuns);
const failed = (error: unknown) => logEvent("bot_schedule_failed", { message: String(error).slice(0, 300) });
type Outcome = Exclude<BotScheduleRun["outcome"], "running">;
type ActiveRun = BotScheduleRun & { baseline: number };

export class BotScheduler {
  readonly views = new VersionedCollection<BotSchedule>();
  readonly alerts = new Map<string, string>();
  private readonly store: Store;
  private readonly hosts: Hosts;
  private readonly queue: ServerSendQueue;
  private readonly bot: BotManager;
  private readonly changed: () => void;
  private readonly stops: (() => void)[];
  private readonly triggering = new Set<string>();
  private readonly targets = new Set<string>();
  private readonly inspecting = new Set<string>();
  private readonly active = new Map<string, ActiveRun>();
  private config?: BotConfig;
  private generation?: number;
  private timer?: ReturnType<typeof setInterval>;

  constructor(store: Store, hosts: Hosts, queue: ServerSendQueue, bot: BotManager, changed: () => void) {
    this.store = store; this.hosts = hosts; this.queue = queue; this.bot = bot; this.changed = changed;
    this.stops = [hosts.onHostsChanged(() => this.connection()), hosts.onTransition((previous, next) => {
      const agent = next ?? previous!;
      if (!this.config || agent.hostId !== this.config.hostId || (next && busy(next))) return;
      for (const run of this.active.values()) if (agent.id === run.botAgentId) void this.inspect(run).catch(failed);
    })];
  }
  dispose() {
    this.config = undefined;
    clearInterval(this.timer);
    for (const stop of this.stops) stop();
  }
  configure(config?: BotConfig) {
    clearInterval(this.timer);
    this.config = config?.enabled ? config : undefined;
    this.generation = undefined;
    this.active.clear();
    if (this.config) for (const run of this.store.runningBotSchedules()) this.active.set(run.id, { ...run, baseline: run.startedAt });
    for (const s of this.store.botSchedules()) this.publish(s);
    this.changed();
    if (!this.config) return;
    this.timer = setInterval(() => void this.tick().catch(failed), 15_000);
    this.timer.unref();
    this.connection();
  }
  private connection() {
    if (!this.config) return;
    // Both Bot partitions share the directory and workspace mirrors with visible agents.
    const generation = this.hosts.syncedGeneration(this.config.hostId);
    if (this.generation === generation) return;
    this.generation = generation;
    if (generation) void this.tick(Date.now(), true).catch(failed);
  }
  list() {
    return this.store.botSchedules().map(s => ({ ...s, running: this.views.get(s.id)?.running ?? false }));
  }
  private view(s: BotSchedule) {
    return { ...s, running: [...this.active.values()].some(run => run.scheduleId === s.id) };
  }
  private publish(s: BotSchedule) {
    this.views.set(s.id, this.view(s));
    const alert = scheduleAlert(s);
    if (alert) this.alerts.set(s.id, alert);
    else this.alerts.delete(s.id);
  }
  refresh(id: string) {
    const s = this.store.botSchedule(id);
    if (s) this.publish(s);
    else { this.views.delete(id); this.alerts.delete(id); }
    this.changed();
  }
  private get(id: string) {
    this.bot.enabled();
    const s = this.store.botSchedule(id);
    if (!s) throw new HttpError(404, "Schedule not found.");
    if (this.triggering.has(id)) throw new HttpError(409, "Schedule is starting. Retry shortly.");
    return s;
  }
  private available(id: string | null) {
    const config = this.bot.enabled();
    const thread = id && this.store.botThread(id);
    return !!thread && thread.hostId === config.hostId && !thread.archivedAt && !thread.deletedAt &&
      (!this.hosts.syncedGeneration(config.hostId) || !!this.hosts.botWorkspaces.get(`${config.hostId}:${id}`));
  }
  checkTarget(id: string | null) {
    if (!id || !this.available(id) || this.bot.pendingThread(id)) throw new HttpError(409, "Choose an active Bot thread.");
  }
  private save(s: BotSchedule) {
    if (exhausted(s, s.updatedAt) || (s.status === "active" && s.nextRunAt === null && s.cron.startsWith("@once "))) {
      s.status = "completed"; s.pauseReason = null;
    }
    if (s.status !== "active") s.nextRunAt = null;
    this.store.saveBotSchedule(s);
    this.publish(s);
    this.changed();
    return this.views.get(s.id)!;
  }
  write(input: unknown, id?: string) {
    this.bot.enabled();
    const prev = id ? this.get(id) : undefined;
    const now = Date.now();
    const patch = prev ? scheduleInput.partial().parse(input) : null;
    // A dedicated workspace is assigned by the scheduler, never by a client or a mode change.
    const keepThread = prev?.targetMode === "thread" && (!patch?.targetMode || patch.targetMode === "thread");
    const s: BotSchedule = prev ? { ...prev, targetWorkspaceId: keepThread ? prev.targetWorkspaceId : null, ...patch, updatedAt: now } : {
      id: randomUUID(), timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      targetMode: "dedicated", targetWorkspaceId: null, provider: null, model: null, thinkingOptionId: null, modeId: null,
      maxRuns: null, expiresAt: null, status: "active", pauseReason: null, runCount: 0, lastRunAt: null, nextRunAt: null,
      createdAt: now, updatedAt: now, ...scheduleInput.parse(input) };
    if (s.targetMode === "thread") {
      if (!s.targetWorkspaceId) throw new HttpError(400, "Missing target thread.");
      this.checkTarget(s.targetWorkspaceId);
    } else {
      if (s.targetWorkspaceId) throw new HttpError(400, "Only thread targets accept a workspace ID.");
      s.targetWorkspaceId = s.targetMode === "dedicated" && prev?.targetMode === "dedicated" ? prev.targetWorkspaceId : null;
    }
    const next = nextBotRun(s.cron, now, s.timezone, { initial: true });
    if (!prev || prev.cron !== s.cron || prev.timezone !== s.timezone) s.nextRunAt = next;
    if (s.pauseReason === "target_thread_removed" && (!keepThread || s.targetWorkspaceId !== prev?.targetWorkspaceId)) s.pauseReason = null;
    return this.save(s);
  }
  pause(id: string) {
    const s = this.get(id);
    return s.status !== "active" ? this.view(s) : this.save({ ...s, status: "paused", pauseReason: null, updatedAt: Date.now() });
  }
  resume(id: string) {
    const s = this.get(id), now = Date.now();
    if (s.status === "active") return this.view(s);
    if (exhausted(s, now)) throw new HttpError(409, "Review the run limit or expiry before resuming.");
    if (s.targetMode === "thread") this.checkTarget(s.targetWorkspaceId);
    const nextRunAt = nextBotRun(s.cron, now, s.timezone, { initial: s.status !== "completed" });
    if (nextRunAt === null) throw new HttpError(409, "Choose a new run time before resuming.");
    return this.save({ ...s, status: "active", pauseReason: null, nextRunAt, updatedAt: now });
  }
  delete(id: string) {
    this.get(id);
    for (const thread of this.store.deleteBotSchedule(id)) {
      if (this.bot.threads.get(thread.workspaceId)) this.bot.threads.set(thread.workspaceId, thread);
    }
    for (const run of this.active.values()) if (run.scheduleId === id) this.active.delete(run.id);
    this.refresh(id);
    return { ok: true };
  }
  run(id: string, authorized?: () => void) { return this.trigger(this.get(id), Date.now(), true, authorized); }
  async stop(id: string) {
    this.get(id);
    const runs = [...this.active.values()].filter(run => run.scheduleId === id);
    if (!runs.length) throw new HttpError(409, "No active run for this schedule.");
    const { hostId } = this.bot.enabled();
    // Settle before cancellation can publish an idle transition or race a pending inspection.
    for (const run of runs) this.finish(run.id, "failed", "Stopped by user");
    if (this.hosts.state(hostId) === "connected") {
      await Promise.allSettled(runs.map(async run => {
        if (run.botAgentId) await this.hosts.get(hostId).driver.cancelAgent(run.botAgentId);
      }));
    }
    return { stopped: runs.length };
  }
  async tick(now = Date.now(), recovery = false) {
    const config = this.config;
    if (!config) return;
    if (this.active.size) {
      const runs = [...this.active.values()].values();
      await Promise.all(Array.from({ length: 4 }, async () => {
        for (const run of runs) {
          if (this.config !== config) return;
          await this.inspect(run, recovery, now).catch(failed);
        }
      }));
    }
    if (this.config !== config) return;
    const work: Promise<unknown>[] = [];
    for (const s of this.store.botSchedules()) {
      try {
        if (s.status === "completed" || this.triggering.has(s.id)) continue;
        if (exhausted(s, now)) { this.save({ ...s, updatedAt: now }); continue; }
        if (s.cron.startsWith("@once ") && nextBotRun(s.cron, now, s.timezone, { initial: true }) === null) {
          this.save({ ...s, status: "completed", pauseReason: null, updatedAt: now });
          continue;
        }
        if (s.status !== "active") continue;
        if (s.targetMode === "thread" && s.targetWorkspaceId && this.bot.pendingThread(s.targetWorkspaceId)) continue;
        if (s.targetMode === "thread" && this.hosts.syncedGeneration(config.hostId) && !this.available(s.targetWorkspaceId)) {
          this.save({ ...s, status: "paused", pauseReason: "target_thread_removed", updatedAt: now });
          continue;
        }
        if (s.nextRunAt === null || now - s.nextRunAt > MISSED_RUN_GRACE_MS)
          this.save({ ...s, nextRunAt: nextBotRun(s.cron, now, s.timezone, { initial: true }), updatedAt: now });
        else if (s.nextRunAt <= now) work.push(this.trigger(s, now, false).catch(failed));
      } catch (e) { failed(e); }
    }
    await Promise.all(work);
  }
  private finish(id: string, outcome: Outcome, error: string | null = null, now = Date.now()) {
    this.active.delete(id);
    const scheduleId = this.store.finishBotScheduleRun(id, outcome, error, now);
    if (scheduleId) this.refresh(scheduleId);
  }
  private async trigger(s: BotSchedule, now: number, manual: boolean, authorized?: () => void) {
    const config = this.config;
    if (!config) throw new HttpError(409, "Bot not ready.");
    const generation = this.hosts.syncedGeneration(config.hostId);
    const next = manual ? null : nextBotRun(s.cron, now, s.timezone);
    const claim = this.store.claimBotSchedule(s.id, manual ? null : s.nextRunAt, next, now);
    if (!claim) {
      // A previously claimed slot may have been restored as next_run_at. Publish its advancement, not a second run.
      if (this.store.botSchedule(s.id)?.nextRunAt !== s.nextRunAt) this.refresh(s.id);
      return;
    }
    const { id, messageId } = claim, ws = s.targetWorkspaceId;
    this.triggering.add(s.id);
    this.refresh(s.id);
    let locked = false, baseline = 0;
    try {
      if (!generation) this.finish(id, "skipped_offline", null, now);
      else if (ws && (this.targets.has(ws) || this.bot.pendingThread(ws) || [...this.active.values()].some(r => r.botWorkspaceId === ws)))
        this.finish(id, "skipped_running", null, now);
      else if (ws && this.available(ws)) {
        this.targets.add(ws); locked = true;
        baseline = await this.sendToThread(s, ws, claim, config, generation, now, authorized) ?? 0;
      } else if (s.targetMode === "thread") {
        this.finish(id, "failed", "Target thread removed.", now);
        const latest = this.store.botSchedule(s.id);
        if (latest?.status === "active") this.save({ ...latest, status: "paused", pauseReason: "target_thread_removed", updatedAt: now });
      } else {
        authorized?.();
        await this.bot.newThread(s.name, s.prompt, { scheduled: { schedule: s, runId: id, messageId } });
      }
    } catch (e) {
      if (this.config === config) this.finish(id, "failed", String(e).slice(0, 500));
    } finally {
      this.triggering.delete(s.id);
      if (locked) this.targets.delete(ws!);
    }
    if (this.config !== config) throw new HttpError(409, "Bot configuration changed.");
    const run = this.store.botScheduleRun(id);
    if (run?.outcome === "running") {
      const active = { ...run, baseline };
      this.active.set(id, active);
      this.refresh(s.id);
      await this.inspect(active).catch(failed);
    }
    if (this.config !== config) throw new HttpError(409, "Bot configuration changed.");
    return this.store.botScheduleRun(id) ?? run;
  }
  private async sendToThread(s: BotSchedule, ws: string, { id, messageId }: { id: string; messageId: string },
    config: BotConfig, generation: number, now: number, authorized?: () => void) {
    const members = () => this.hosts.botAgents.snapshot().filter(a => a.workspaceId === ws && a.hostId === config.hostId && !a.parentAgentId)
      .sort((a, b) => b.activityAt - a.activityAt);
    const agent = members()[0];
    if (!agent) throw new Error("No active agent in target thread.");
    this.store.bindBotScheduleRun(id, ws, agent.id);
    const driver = this.hosts.get(config.hostId).driver;
    const ready = () => {
      if (this.config !== config) return false;
      if (generation !== this.hosts.syncedGeneration(config.hostId)) { this.finish(id, "skipped_offline", null, now); return false; }
      const current = members();
      if (current[0]?.id !== agent.id || !this.available(ws) || this.bot.pendingThread(ws) || current.some(a => busy(a) || this.queue.list(a.hostId, a.id).length)) {
        this.finish(id, "skipped_running", null, now);
        return false;
      }
      authorized?.();
      return true;
    };
    if (!ready()) return;
    const pending = supportsHostMessageQueue(driver) && (await driver.listAgentQueue(agent.id)).items.length;
    if (!ready()) return;
    if (pending) { this.finish(id, "skipped_running", null, now); return; }
    const options = { messageId, activeTurnBehavior: "queue" as const };
    const updatedAt = () => this.hosts.agentFacts(config.hostId, agent.id)?.updatedAt || agent.activityAt;
    if (s.provider && s.provider !== agent.provider) {
      const baseline = updatedAt();
      await driver.switchAgentProvider(agent.id, { ...options, text: s.prompt, provider: s.provider, model: s.model,
        thinkingOptionId: s.thinkingOptionId, modeId: s.modeId });
      return baseline;
    }
    const guard = { expectedProvider: agent.provider };
    if (s.model && s.model !== agent.model) { await driver.setAgentModel(agent.id, s.model, guard); if (!ready()) return; }
    if (s.thinkingOptionId && s.thinkingOptionId !== agent.thinking) { await driver.setAgentThinkingOption(agent.id, s.thinkingOptionId, guard); if (!ready()) return; }
    if (s.modeId && s.modeId !== agent.modeId) { await driver.setAgentMode(agent.id, s.modeId, guard); if (!ready()) return; }
    const baseline = updatedAt();
    await driver.sendAgentMessage(agent.id, s.prompt, options);
    return baseline;
  }
  private async inspect(run: ActiveRun, recovery = false, now = Date.now()) {
    const config = this.config;
    if (!config || this.inspecting.has(run.id) || this.triggering.has(run.scheduleId) || !this.active.has(run.id)) return;
    const generation = this.hosts.syncedGeneration(config.hostId);
    const stale = now - run.startedAt > STALE_RUN_MS;
    const timeout = () => this.finish(run.id, "uncertain", "Timed out after 12h without confirmed completion", now);
    if (!generation && !stale) return;
    const key = `${config.hostId}:${run.botAgentId}`, a = this.hosts.botAgents.get(key);
    const current = () => config === this.config && generation === this.hosts.syncedGeneration(config.hostId) &&
      this.active.get(run.id) === run && this.hosts.botAgents.get(key) === a;
    const orphan = () => {
      if (stale) return timeout();
      if (recovery || now - run.startedAt >= 60_000) this.finish(run.id, "uncertain", "Could not confirm the scheduled turn.", now);
    };
    if (!run.botAgentId || this.hosts.state(config.hostId) !== "connected") return orphan();
    if (!stale) {
      if (!a || !run.messageId || a.workspaceId !== run.botWorkspaceId) return orphan();
      if (busy(a)) return;
    }
    this.inspecting.add(run.id);
    try {
      const driver = this.hosts.get(config.hostId).driver;
      // The timeline can show the prompt before the directory reports the new running turn.
      const live = (await driver.fetchAgent(run.botAgentId))?.agent;
      if (!current()) return;
      if (live?.status === "running" || live?.activeTurn) return;
      if (!live || !a || !run.messageId || a.workspaceId !== run.botWorkspaceId) return orphan();
      if (live.status === "initializing" || live.pendingPermissions?.length || getAgentWaitingOn(live)) return stale ? timeout() : undefined;
      const entries: Awaited<ReturnType<typeof driver.fetchAgentTimeline>>["entries"] = [];
      let cursor: TimelineCursor | null = null, index = -1;
      for (let i = 0; i < 3; i++) {
        const page = await driver.fetchAgentTimeline(a.id, { direction: cursor ? "before" : "tail", ...(cursor ? { cursor } : {}),
          projection: "projected", wholeTurns: false, limit: 200 });
        if (!current()) return;
        const batch = page.entries.slice(-200);
        entries.unshift(...batch);
        index = batch.findIndex(({ item }) => item.type === "user_message" &&
          (item.clientMessageId === run.messageId || item.messageId === run.messageId));
        if (index >= 0 || !page.hasOlder || !page.startCursor || !batch.length) break;
        cursor = page.startCursor;
      }
      if (index < 0) {
        if (!stale && supportsHostMessageQueue(driver) && (await driver.listAgentQueue(a.id)).items.some(m => m.id === run.messageId)) return;
        if (current()) orphan();
        return;
      }
      // Never infer the outcome of a previous turn from a later turn's agent state.
      let answered = false;
      for (const { item } of entries.slice(index + 1)) {
        if (item.type === "user_message") return this.finish(run.id, "uncertain", "Another turn followed before completion could be confirmed.");
        if (item.type === "error") return this.finish(run.id, "failed", item.message.slice(0, 500));
        if (item.type === "assistant_message") answered = true;
      }
      if (live.status === "error" && Date.parse(live.updatedAt) > run.baseline) this.finish(run.id, "failed", live.lastError?.slice(0, 500));
      else if (answered && live.status !== "error") this.finish(run.id, "completed");
      else orphan();
    } catch (e) {
      if (current()) orphan();
      throw e;
    } finally { this.inspecting.delete(run.id); }
  }
}
