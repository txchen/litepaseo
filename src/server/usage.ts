import { supportsUsageReports } from "@getpaseo/client/internal/daemon-client-core";
import type { AgentSummary } from "../shared/wire.ts";
import type { Hosts } from "./hosts.ts";

/** Paseo's daemon caches usage for 5 minutes; reading more often only re-reads its copy. */
const FRESH_MS = 5 * 60_000;
const FAILED_RETRY_MS = 60_000;

export interface UsageWindow {
  id: string;
  label: string;
  shortLabel: string | null;
  remainingPct: number | null;
  resetsAt: string | null;
  durationSeconds?: number | null;
  runsOutAt?: string | null;
  shortfallPct?: number | null;
  summary?: boolean;
  tone: string | null;
}
export interface UsageBalance {
  id: string;
  label: string;
  used: number | null;
  remaining: number | null;
  limit: number | null;
  unit: "usd" | "credits" | "requests" | "tokens";
  resetsAt: string | null;
  tone: string | null;
}
export interface UsageAccount {
  /** Same provider, plan and reset times on several hosts is one account. */
  key: string;
  reportId?: string;
  hostIds: string[];
  refresh?: "manual" | "automatic";
  details?: { id: string; label: string; value: string; tone?: string }[];
  retryAt?: string | null;
  providerId: string;
  name: string;
  plan: string | null;
  source: string | null;
  status: string;
  error: string | null;
  windows: UsageWindow[];
  balances?: UsageBalance[];
  hosts: string[];
}
export interface UsageReport {
  fetchedAt: string | null;
  accounts: UsageAccount[];
  unavailableHosts: { hostId: string; label: string; error: string }[];
}

type HostUsage = { at: number; ok: boolean; providers: any[]; error?: string };

/**
 * Usage across every connected host. Each host is read at most once per freshness window and
 * only when someone asks (nothing polls while no screen shows usage); concurrent requests share
 * one in-flight read per host.
 */
export class UsageService {
  private readonly hosts: Hosts;
  private readonly cache = new Map<string, HostUsage>();
  private readonly inflight = new Map<string, Promise<HostUsage>>();
  private readonly targeted = new Map<string, { at: number; pending?: Promise<HostUsage> }>();
  private readonly now: () => number;
  private readonly generations = new Map<string, number>();
  private readonly stopTransitions: () => void;

  constructor(hosts: Hosts, now: () => number = Date.now) {
    this.hosts = hosts;
    this.now = now;
    const running = (a: AgentSummary | null | undefined) => !!a && (a.turnActive === true || a.state === "running" || a.status === "running" || a.status === "initializing");
    this.stopTransitions = hosts.onTransition((previous, next) => {
      if (running(previous) && !running(next) && previous) {
        this.generations.set(previous.hostId, (this.generations.get(previous.hostId) ?? 0) + 1);
        const cached = this.cache.get(previous.hostId);
        if (cached) cached.at = 0;
      }
    });
  }

  dispose() { this.stopTransitions(); }

  async report(force = false, reportId?: string, hostIds?: string[]): Promise<UsageReport> {
    // Removed hosts never come back under the same ID: their readings go.
    for (const id of this.cache.keys()) if (!this.hosts.clients.has(id)) this.cache.delete(id);
    for (const key of this.targeted.keys()) if (!this.hosts.clients.has(JSON.parse(key)[0])) this.targeted.delete(key);
    for (const id of this.generations.keys()) if (!this.hosts.clients.has(id)) this.generations.delete(id);
    const ids = [...this.hosts.clients.keys()].filter((id) => this.hosts.state(id) === "connected");
    const results = await Promise.all(ids.map(async (id) => {
      const targeted = !reportId || !hostIds || hostIds.includes(id);
      return [id, await this.read(id, force && targeted, targeted ? reportId : undefined)] as const;
    }));
    const accounts = new Map<string, UsageAccount>();
    const accountUpdatedAt = new Map<string, number>();
    // Some daemons reconstruct absolute resets from a countdown. Compare with the
    // original sample (not a rounded minute bucket, nor the last host in a chain).
    const samples = new Map<string, { key: string; times: (string | null)[] }[]>();
    const unavailableHosts: UsageReport["unavailableHosts"] = [];
    let newest = 0;
    // Per-report recency selects duplicate readings; full-list recency breaks ties.
    for (const [hostId, usage] of results.sort((a, b) => b[1].at - a[1].at)) {
      const label = this.hosts.label(hostId) || hostId;
      if (!usage.ok || usage.error) {
        unavailableHosts.push({ hostId, label, error: usage.error ?? "Usage unavailable" });
        if (!usage.ok) continue;
      }
      newest = Math.max(newest, usage.at);
      for (const p of usage.providers) {
        const updatedAt = p.updatedAt;
        newest = Math.max(newest, updatedAt);
        const windows: UsageWindow[] = (p.windows ?? []).map((w: any) => ({
          id: String(w.id),
          label: String(w.label),
          shortLabel: w.shortLabel ?? null,
          remainingPct:
            typeof w.remainingPct === "number"
              ? w.remainingPct
              : typeof w.usedPct === "number"
                ? Math.max(0, 100 - w.usedPct)
                : null,
          resetsAt: w.resetsAt ?? null,
          ...(typeof w.durationSeconds === "number" ? { durationSeconds: w.durationSeconds } : {}),
          ...(typeof w.runsOutAt === "string" ? { runsOutAt: w.runsOutAt } : {}),
          ...(typeof w.shortfallPct === "number" ? { shortfallPct: w.shortfallPct } : {}),
          ...(typeof w.summary === "boolean" ? { summary: w.summary } : {}),
          tone: w.tone ?? null,
        }));
        const balances: UsageBalance[] = (p.balances ?? []).map((b: any) => ({
          id: String(b.id),
          label: String(b.label),
          used: typeof b.used === "number" ? b.used : null,
          remaining: typeof b.remaining === "number" ? b.remaining : null,
          limit: typeof b.limit === "number" ? b.limit : null,
          unit: (b.unit === "usd" || b.unit === "credits" || b.unit === "requests" || b.unit === "tokens") ? b.unit : "credits",
          resetsAt: b.resetsAt ?? null,
          tone: b.tone ?? null,
        }));
        if (!p.reportId && !windows.length && !balances.length && p.status === "unavailable" && !p.problem && !p.error) continue; // provider not signed in there
        let key = [
          p.reportId ?? "",
          p.accountLabel ?? "",
          p.providerId,
          p.planLabel ?? "",
          p.sourceLabel ?? "",
          ...windows.map((w) => `${w.id}@${w.resetsAt ?? ""}`),
          ...balances.map((b) => `b:${b.id}@${b.resetsAt ?? ""}`),
        ].join("|");
        const namedAccount = p.reportId && typeof p.accountLabel === "string" && p.accountLabel.includes("@");
        if (namedAccount && p.status === "available") {
          const periods = [
            ...windows.map(w => ({ id: "w:" + w.id, reset: w.resetsAt })),
            ...balances.map(b => ({ id: "b:" + b.id, reset: b.resetsAt })),
          ].sort((a, b) => a.id.localeCompare(b.id));
          const identity = JSON.stringify([p.providerId, p.reportId, p.accountLabel, p.planLabel, p.sourceLabel, periods.map(x => x.id)]);
          const candidates = samples.get(identity) ?? [];
          const times = periods.map(x => x.reset);
          const match = candidates.find(sample => sample.times.every((time, i) => {
            const other = times[i];
            return time === other || (!!time && !!other && Math.abs(Date.parse(time) - Date.parse(other)) <= 60_000);
          }));
          if (match) key = match.key;
          else {
            key = JSON.stringify([identity, times]);
            candidates.push({ key, times });
            samples.set(identity, candidates);
          }
        }
        const freshness = namedAccount && Number.isFinite(p.observedAtMs) ? p.observedAtMs : updatedAt;
        const existing = accounts.get(key);
        if (existing) {
          if (!existing.hosts.includes(label)) existing.hosts.push(label);
          if (!existing.hostIds.includes(hostId)) existing.hostIds.push(hostId);
          if (freshness <= accountUpdatedAt.get(key)!) continue;
        }
        accountUpdatedAt.set(key, freshness);
        accounts.set(key, {
            key,
            ...(p.reportId ? { reportId: p.reportId } : {}),
            ...(p.refresh ? { refresh: p.refresh } : {}),
            ...(p.details ? { details: p.details } : {}),
            ...(p.retryAt !== undefined ? { retryAt: p.retryAt } : {}),
            hostIds: existing?.hostIds ?? [hostId],
            providerId: String(p.providerId),
            name: String(p.displayName ?? p.providerId),
            plan: p.planLabel ?? null,
            source: p.sourceLabel ?? null,
            status: String(p.status),
            error: p.error ?? usageProblem(p.problem),
            windows,
            ...(balances.length ? { balances } : {}),
            hosts: existing?.hosts ?? [label],
          });
      }
    }
    return {
      fetchedAt: newest ? new Date(newest).toISOString() : null,
      accounts: [...accounts.values()].sort(
        (a, b) => a.name.localeCompare(b.name) || (a.plan ?? "").localeCompare(b.plan ?? "") || a.key.localeCompare(b.key),
      ),
      unavailableHosts,
    };
  }

  private async read(hostId: string, force: boolean, reportId?: string): Promise<HostUsage> {
    const targetKey = JSON.stringify([hostId, reportId]);
    const target = reportId ? this.targeted.get(targetKey) : undefined;
    if (target?.pending) return target.pending;
    if (target && this.now() - target.at < 30_000 && this.cache.has(hostId)) return this.cache.get(hostId)!;
    const pending = this.inflight.get(hostId);
    if (pending) {
      await pending;
      return this.read(hostId, force, reportId);
    }
    const cached = this.cache.get(hostId);
    const age = cached ? this.now() - cached.at : Infinity;
    if (!reportId && cached && cached.at > 0 && age < (cached.ok ? FRESH_MS : FAILED_RETRY_MS) && !(force && age > 30_000))
      return cached;
    const generation = this.generations.get(hostId) ?? 0;
    // Turn-end invalidation must also bypass the daemon cache, but only for automatic sources.
    const forceRefresh = force || (cached?.at === 0 && generation > 0);
    const request = (async (): Promise<HostUsage> => {
      try {
        const { driver, api } = this.hosts.get(hostId);
        if (typeof driver.listUsageReports === "function" && supportsUsageReports(driver.getLastServerInfoMessage()?.features)) {
          const normalize = (entries: Awaited<ReturnType<typeof driver.listUsageReports>>["reports"]) => entries.map((entry) => ({
            ...entry.report,
            updatedAt: this.now(),
            observedAtMs: Date.parse((entry.report.status === "available" && entry.report.observedAt) || entry.successfulAt || entry.fetchedAt),
            reportId: entry.id,
            providerId: entry.sourceId,
            accountLabel: entry.account.label,
            displayName: entry.account.label ? `${entry.sourceLabel} · ${entry.account.label}` : entry.sourceLabel,
            sourceLabel: entry.sourceLabel,
            refresh: entry.refresh,
          }));
          // Discovery never forces manual sources. Global refresh targets automatic entries only.
          let providers = cached?.ok ? cached.providers : normalize((await driver.listUsageReports({ forceRefresh: false })).reports);
          if (reportId && !providers.some((p) => p.reportId === reportId))
            return { at: cached?.at ?? this.now(), ok: true, providers };
          const reportIds = reportId ? [reportId] : forceRefresh ? providers.filter((p) => p.refresh !== "manual").map((p) => p.reportId) : undefined;
          if ((forceRefresh && reportIds?.length) || (!forceRefresh && cached?.ok)) {
            const updated = normalize((await driver.listUsageReports({ forceRefresh, ...(reportIds ? { reportIds } : {}) })).reports);
            providers = reportIds ? [...providers.filter((p) => !reportIds.includes(p.reportId)), ...updated] : updated;
          }
          return { at: reportId ? cached?.at ?? 0 : this.now(), ok: true, providers };
        }
        // Legacy hosts cannot target individual reports.
        if (reportId && cached) return cached;
        const result = await api.providers.listUsage();
        const updatedAt = this.now();
        return { at: updatedAt, ok: true, providers: ((result as any).providers ?? []).map((p: any) => ({ ...p, updatedAt })) };
      } catch (error) {
        if (reportId && cached?.ok) return { ...cached, error: (error as Error).message || "Usage unavailable" };
        return { at: this.now(), ok: false, providers: [], error: (error as Error).message || "Usage unavailable" };
      }
    })().then((usage) => {
      if ((this.generations.get(hostId) ?? 0) !== generation) usage.at = 0;
      if (this.hosts.clients.has(hostId)) this.cache.set(hostId, usage);
      this.inflight.delete(hostId);
      if (reportId) this.targeted.set(targetKey, { at: this.now() });
      return usage;
    });
    if (reportId) this.targeted.set(targetKey, { at: this.now(), pending: request });
    this.inflight.set(hostId, request);
    return request;
  }
}

/** Keep actionable protocol failures visible, unlike unsigned-in legacy providers. */
function usageProblem(problem: any): string | null {
  if (!problem) return null;
  const refreshedBy = problem.refreshedBy ? ` Refresh with ${problem.refreshedBy}.` : "";
  switch (problem.kind) {
    case "expired": return `Credentials expired at ${problem.expiresAt}.${refreshedBy}`;
    case "rejected": return `Credentials rejected (status ${problem.status}).${refreshedBy}`;
    case "no_quota": return `No quota: ${problem.detail}`;
    default: return null;
  }
}
