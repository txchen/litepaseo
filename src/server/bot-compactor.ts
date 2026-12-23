import { randomUUID } from "node:crypto";
import {
  BOT_AUTO_COMPACT_MESSAGE_PREFIX,
  effectiveBotAutoCompactThreshold,
  type AgentSummary,
  type BotConfig,
} from "../shared/wire.ts";
import { supportsHostMessageQueue } from "./host-queue.ts";
import type { Hosts } from "./hosts.ts";
import { logEvent } from "./log-event.ts";
import type { Store } from "./store.ts";

export const BOT_AUTO_COMPACT_PROMPT =
  "/compact Preserve active dispatch IDs, target host/workspace/agent bindings, pending user decisions, and updated Bot knowledge paths; drop verbose worker logs and routine status checks.";

const RPC_TIMEOUT_MS = 5_000;
const COMPACTING_MAX_MS = 120_000;
const COMPACTING_UNSTARTED_MAX_MS = 5_000;
const COMPACTING_FINISH_WINDOW_MS = 2_000;

interface AttemptHistory {
  attemptedAt: number;
  contextAtAttempt: number;
  droppedBelow: boolean;
  failures: number;
}

interface CompactingTurn {
  workspaceId: string;
  messageId: string;
  startedAt: number;
  sentAt: number | null;
  contextBefore: number;
  sawRunning: boolean;
  finishedAt: number | null;
}

interface PendingPostUsage {
  workspaceId: string;
  messageId: string;
  contextBefore: number;
}

export interface BotAutoCompactorOptions {
  debounceMs?: number;
  cooldownMs?: number;
  hysteresisTokens?: number;
  maxBackoffMs?: number;
  runExclusive?: <T>(workspaceId: string, fn: () => Promise<T>) => Promise<T>;
  hasPendingLocalQueue?: (hostId: string, agentId: string) => boolean;
}

const isIdleForCompact = (a: AgentSummary) =>
  !a.turnActive
  && !["running", "waiting", "needs_input"].includes(a.state)
  && a.status !== "initializing"
  && a.status !== "error"
  && a.pendingPermissions.length === 0;

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), ms); timer.unref(); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Automatically compacts idle Bot coordinator threads when context usage crosses the configured
 * ceiling (capped at 72% of the model's context window), preventing 1M-window models from
 * accumulating huge per-turn prompt-cache read costs.
 */
export class BotAutoCompactor {
  private readonly store: Store;
  private readonly hosts: Hosts;
  private readonly debounceMs: number;
  private readonly cooldownMs: number;
  private readonly hysteresisTokens: number;
  private readonly maxBackoffMs: number;
  private readonly runExclusive: <T>(workspaceId: string, fn: () => Promise<T>) => Promise<T>;
  private readonly hasPendingLocalQueue: (hostId: string, agentId: string) => boolean;
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly inFlight = new Set<string>();
  private readonly history = new Map<string, AttemptHistory>();
  private readonly compacting = new Map<string, CompactingTurn>();
  private readonly awaitingAfter = new Map<string, PendingPostUsage>();
  private readonly compactSupport = new Map<string, boolean>();
  private readonly stops: (() => void)[];
  private config: BotConfig | null = null;
  private disposed = false;

  constructor(store: Store, hosts: Hosts, options: BotAutoCompactorOptions = {}) {
    this.store = store;
    this.hosts = hosts;
    this.debounceMs = options.debounceMs ?? 25_000;
    this.cooldownMs = options.cooldownMs ?? 5 * 60_000;
    this.hysteresisTokens = options.hysteresisTokens ?? 30_000;
    this.maxBackoffMs = options.maxBackoffMs ?? 60 * 60_000;
    this.runExclusive = options.runExclusive ?? ((_ws, fn) => fn());
    this.hasPendingLocalQueue = options.hasPendingLocalQueue ?? (() => false);
    this.stops = [
      hosts.onTransition((prev, next) => {
        const key = (next ?? prev!).key;
        if (!next) {
          this.cancel(key);
          this.history.delete(key);
          this.compacting.delete(key);
          this.awaitingAfter.delete(key);
          return;
        }
        const activeCompact = this.compacting.get(key);
        if (activeCompact) {
          if (activeCompact.finishedAt !== null && next.turnActive) {
            // A subsequent real turn has started; stop treating this agent as compacting immediately.
            this.compacting.delete(key);
          } else if (next.turnActive) {
            activeCompact.sawRunning = true;
          } else if (activeCompact.sawRunning && prev?.turnActive && !next.turnActive) {
            activeCompact.finishedAt = Date.now();
            this.store.updateBotCompaction(activeCompact.workspaceId, activeCompact.messageId, { completedAt: activeCompact.finishedAt });
          } else if (!activeCompact.sawRunning && !next.turnActive && next.contextUsed != null && next.contextUsed < activeCompact.contextBefore) {
            // Fast/in-place compaction completed without an observed turnActive snapshot.
            activeCompact.finishedAt = Date.now();
            this.store.updateBotCompaction(activeCompact.workspaceId, activeCompact.messageId, {
              completedAt: activeCompact.finishedAt,
              contextAfter: next.contextUsed,
            });
            this.awaitingAfter.delete(key);
          }
        }
        const pendingAfter = this.awaitingAfter.get(key);
        if (pendingAfter && next.contextUsed != null && next.contextUsed < pendingAfter.contextBefore) {
          this.store.updateBotCompaction(pendingAfter.workspaceId, pendingAfter.messageId, { contextAfter: next.contextUsed });
          this.awaitingAfter.delete(key);
        } else if (!pendingAfter && next.workspaceId && next.contextUsed != null && prev?.contextUsed != null && next.contextUsed < prev.contextUsed) {
          const unresolved = this.store.botThreadCompactions(next.workspaceId).find(
            r => r.agentId === next.id && r.contextAfter === null && next.contextUsed! < r.contextBefore,
          );
          if (unresolved) {
            this.store.updateBotCompaction(next.workspaceId, unresolved.messageId, { contextAfter: next.contextUsed });
          }
        }
        if (hosts.botAgents.get(key)) this.evaluate(next);
      }),
      hosts.onHostsChanged(() => this.scan()),
    ];
  }

  /** True while an auto-compaction turn is active or has just settled (used by Notifier). */
  isCompacting(agentKey: string, now = Date.now()): boolean {
    const entry = this.compacting.get(agentKey);
    if (!entry) return false;
    if (entry.finishedAt !== null) {
      if (now - entry.finishedAt <= COMPACTING_FINISH_WINDOW_MS) return true;
      this.compacting.delete(agentKey);
      return false;
    }
    if (!entry.sawRunning && entry.sentAt !== null && now - entry.sentAt > COMPACTING_UNSTARTED_MAX_MS) {
      this.compacting.delete(agentKey);
      return false;
    }
    if (now - entry.startedAt <= COMPACTING_MAX_MS) return true;
    this.compacting.delete(agentKey);
    return false;
  }

  configure(config?: BotConfig) {
    const next = config?.enabled ? config : null;
    if (this.config?.hostId !== next?.hostId) this.compactSupport.clear();
    this.config = next;
    for (const key of [...this.timers.keys()]) this.cancel(key);
    if (!next) {
      this.history.clear();
      this.compacting.clear();
      this.awaitingAfter.clear();
      return;
    }
    this.scan();
  }

  dispose() {
    this.disposed = true;
    this.config = null;
    for (const key of [...this.timers.keys()]) this.cancel(key);
    this.history.clear();
    this.compacting.clear();
    this.awaitingAfter.clear();
    this.compactSupport.clear();
    for (const stop of this.stops) stop();
  }

  private scan() {
    if (this.disposed || !this.config?.enabled) return;
    for (const agent of this.hosts.botAgents.snapshot()) this.evaluate(agent);
  }

  private cancel(key: string) {
    const timer = this.timers.get(key);
    if (!timer) return;
    clearTimeout(timer);
    this.timers.delete(key);
  }

  private checkEligibility(agent: AgentSummary, now: number): { ready: true; threshold: number } | { ready: false; retryAfterMs?: number } {
    const config = this.config;
    if (!config?.enabled || agent.hostId !== config.hostId || !agent.workspaceId) return { ready: false };
    const threshold = effectiveBotAutoCompactThreshold(config.autoCompactTokens, agent.contextMax);
    if (threshold === null || agent.contextUsed == null) return { ready: false };

    let prior = this.history.get(agent.key);
    if (!prior) {
      const persisted = this.store.botThreadCompactions(agent.workspaceId).find(r => r.agentId === agent.id);
      if (persisted && persisted.contextAfter === null && persisted.contextBefore === agent.contextUsed) {
        prior = { attemptedAt: persisted.startedAt, contextAtAttempt: persisted.contextBefore, droppedBelow: false, failures: 0 };
        this.history.set(agent.key, prior);
        this.awaitingAfter.set(agent.key, { workspaceId: agent.workspaceId, messageId: persisted.messageId, contextBefore: persisted.contextBefore });
      }
    }
    if (prior && agent.contextUsed < threshold) prior.droppedBelow = true;
    if (agent.contextUsed < threshold) return { ready: false };

    const thread = this.store.botThread(agent.workspaceId);
    if (!thread || thread.hostId !== config.hostId || thread.archivedAt || thread.deletedAt) return { ready: false };
    if (!isIdleForCompact(agent) || !this.hosts.syncedGeneration(agent.hostId)) return { ready: false };
    if (this.hasPendingLocalQueue(agent.hostId, agent.id)) return { ready: false };

    if (prior) {
      // Only enforce hysteresis after a delivered compaction; transient RPC send failures retry via backoff.
      if (prior.failures === 0 && !prior.droppedBelow && agent.contextUsed < prior.contextAtAttempt + this.hysteresisTokens) {
        return { ready: false };
      }
      const cooldown = prior.failures > 0
        ? Math.min(this.cooldownMs * 2 ** (prior.failures - 1), this.maxBackoffMs)
        : this.cooldownMs;
      const remaining = prior.attemptedAt + cooldown - now;
      if (remaining > 0) return { ready: false, retryAfterMs: remaining };
    }
    return { ready: true, threshold };
  }

  private evaluate(agent: AgentSummary) {
    if (this.disposed || !this.config?.enabled) return;
    const status = this.checkEligibility(agent, Date.now());
    if (!status.ready) {
      this.cancel(agent.key);
      if (status.retryAfterMs !== undefined && !this.inFlight.has(agent.key)) {
        this.schedule(agent.key, Math.max(this.debounceMs, status.retryAfterMs));
      }
      return;
    }
    if (this.inFlight.has(agent.key) || this.timers.has(agent.key)) return;
    this.schedule(agent.key, this.debounceMs);
  }

  private schedule(key: string, delayMs: number) {
    this.cancel(key);
    const timer = setTimeout(() => {
      this.timers.delete(key);
      void this.attempt(key);
    }, delayMs);
    timer.unref();
    this.timers.set(key, timer);
  }

  private async supportsCompact(hostId: string, generation: number, agent: AgentSummary): Promise<boolean> {
    const cacheKey = `${hostId}:${generation}:${agent.provider}`;
    const cached = this.compactSupport.get(cacheKey);
    if (cached !== undefined) return cached;
    const driver = this.hosts.get(hostId).driver;
    if (typeof driver.listCommands !== "function") return false;
    try {
      const res = await withTimeout(driver.listCommands({ agentId: agent.id }), RPC_TIMEOUT_MS);
      if (!res || res.error || !Array.isArray(res.commands)) return false;
      const supported = res.commands.some(cmd => cmd.name.toLowerCase() === "compact" && cmd.kind !== "skill");
      this.compactSupport.set(cacheKey, supported);
      return supported;
    } catch {
      return false;
    }
  }

  private async attempt(key: string) {
    if (this.disposed || this.inFlight.has(key)) return;
    const config = this.config;
    const initial = this.hosts.botAgents.get(key);
    if (!config?.enabled || !initial?.workspaceId) return;
    const generation = this.hosts.syncedGeneration(initial.hostId);
    if (!generation) return;

    this.inFlight.add(key);
    let compactSupported = true;
    try {
      // Probe command support before taking the per-workspace origin lock so slow RPCs do not block callbacks.
      compactSupported = await this.supportsCompact(initial.hostId, generation, initial);
      if (!compactSupported) return;

      await this.runExclusive(initial.workspaceId, async () => {
        if (this.disposed || this.config !== config || this.hosts.syncedGeneration(initial.hostId) !== generation) return;
        const current = this.hosts.botAgents.get(key);
        if (!current || current.workspaceId !== initial.workspaceId) return;
        const check = this.checkEligibility(current, Date.now());
        if (!check.ready) return;

        const driver = this.hosts.get(current.hostId).driver;
        if (supportsHostMessageQueue(driver)) {
          try {
            const queue = await withTimeout(driver.listAgentQueue(current.id), RPC_TIMEOUT_MS);
            if (!queue || (queue.items?.length ?? 0) > 0) return;
          } catch {
            return;
          }
        }
        if (this.disposed || this.config !== config || this.hosts.syncedGeneration(current.hostId) !== generation) return;
        const live = this.hosts.botAgents.get(key);
        if (!live || live.workspaceId !== initial.workspaceId) return;
        const finalCheck = this.checkEligibility(live, Date.now());
        if (!finalCheck.ready) return;

        const messageId = `${BOT_AUTO_COMPACT_MESSAGE_PREFIX}${randomUUID()}`;
        const contextAtAttempt = live.contextUsed!;
        const prior = this.history.get(key);
        const startedAt = Date.now();
        const turn: CompactingTurn = {
          workspaceId: live.workspaceId!,
          messageId,
          startedAt,
          sentAt: null,
          contextBefore: contextAtAttempt,
          sawRunning: false,
          finishedAt: null,
        };
        this.compacting.set(key, turn);
        try {
          await driver.sendAgentMessage(live.id, BOT_AUTO_COMPACT_PROMPT, { messageId, activeTurnBehavior: "queue" });
          turn.sentAt = Date.now();
          this.store.recordBotCompaction(live.workspaceId!, {
            messageId,
            agentId: live.id,
            contextBefore: contextAtAttempt,
            contextMax: live.contextMax ?? null,
            threshold: finalCheck.threshold,
            contextAfter: null,
            startedAt,
            completedAt: null,
          });
          this.awaitingAfter.set(key, { workspaceId: live.workspaceId!, messageId, contextBefore: contextAtAttempt });
          this.history.set(key, {
            attemptedAt: Date.now(),
            contextAtAttempt,
            droppedBelow: false,
            failures: 0,
          });
          logEvent("bot_autocompact_sent", {
            agentId: live.id,
            workspaceId: live.workspaceId,
            contextUsed: contextAtAttempt,
            contextMax: live.contextMax,
            threshold: finalCheck.threshold,
          });
        } catch (error) {
          this.compacting.delete(key);
          this.history.set(key, {
            attemptedAt: Date.now(),
            contextAtAttempt: prior?.contextAtAttempt ?? 0,
            droppedBelow: prior?.droppedBelow ?? true,
            failures: (prior?.failures ?? 0) + 1,
          });
          logEvent("bot_autocompact_failed", {
            agentId: live.id,
            message: String(error).slice(0, 300),
          });
        }
      });
    } finally {
      this.inFlight.delete(key);
      if (!this.disposed && compactSupported) {
        const latest = this.hosts.botAgents.get(key);
        if (latest) this.evaluate(latest);
      }
    }
  }
}
