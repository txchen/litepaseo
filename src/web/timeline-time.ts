import type { AgentMetric, TimelineRow } from "../shared/wire.ts";

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "0s";
  const s = ms / 1000;
  if (s < 60) return `${Math.floor(s)}s`;
  const m = Math.floor(s / 60);
  if (m < 60) {
    const rest = Math.floor(s) % 60;
    return rest ? `${m}m ${rest}s` : `${m}m`;
  }
  const h = Math.floor(m / 60),
    rest = m % 60;
  return rest ? `${h}h ${rest}m` : `${h}h`;
}

const timeOfDay = (d: Date) => d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
const dayIndex = (d: Date) => Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86_400_000);

export function formatFullTimestamp(at: Date): string {
  return `${at.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}, ${timeOfDay(at)}`;
}

export function formatMessageTimestamp(at: Date, now = new Date()): string {
  const t = timeOfDay(at);
  const days = dayIndex(now) - dayIndex(at);
  if (days === 0) return t;
  if (days === -1) return `Tomorrow ${t}`;
  if (days < 7 && days > -7 && at.getFullYear() === now.getFullYear()) {
    return `${at.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" })}, ${t}`;
  }
  return formatFullTimestamp(at);
}

export function formatDayDivider(at: Date, now = new Date()): string {
  const days = dayIndex(now) - dayIndex(at);
  const sameYear = at.getFullYear() === now.getFullYear();
  const dateOnly = at.toLocaleDateString(undefined, sameYear
    ? { day: "numeric", month: "short" }
    : { day: "numeric", month: "short", year: "numeric" });
  if (days === 0) return `Today · ${dateOnly}`;
  if (days === 1) return `Yesterday · ${dateOnly}`;
  return at.toLocaleDateString(undefined, sameYear
    ? { weekday: "short", day: "numeric", month: "short" }
    : { weekday: "short", day: "numeric", month: "short", year: "numeric" });
}

export function dayDividers(rows: readonly TimelineRow[], now = new Date()): Map<number, string> {
  const out = new Map<number, string>();
  let lastDay: number | null = null;
  for (const row of rows) {
    const ms = Date.parse(row.timestamp);
    if (!Number.isFinite(ms)) continue;
    const at = new Date(ms);
    const day = dayIndex(at);
    if (day !== lastDay) {
      out.set(row.seqStart, formatDayDivider(at, now));
      lastDay = day;
    }
  }
  return out;
}

export function relativeAge(at: number, now = Date.now()): string {
  if (!at) return "";
  const s = Math.max(0, (now - at) / 1000);
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)}d`;
  if (s < 86400 * 35) return `${Math.floor(s / 86400 / 7)}w`;
  return new Date(at).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export interface TurnFooter {
  model?: string;
  at: string;
  fullAt: string;
  took: string;
  messages: number[];
  metrics?: AgentMetric[];
}

export function turnFooters(
  rows: TimelineRow[],
  lastFinished: boolean,
  now = new Date(),
  displayed?: ReadonlySet<number>,
): Map<number, TurnFooter> {
  const out = new Map<number, TurnFooter>();
  let current: {
    id: string;
    first: TimelineRow;
    last: TimelineRow;
    lastDisplayed: TimelineRow | null;
    messages: number[];
    metrics?: AgentMetric[];
  } | null = null;
  const close = (finished: boolean) => {
    if (!current || !finished) return;
    const end = Date.parse(current.last.timestamp);
    if (!Number.isFinite(end)) return;
    const start = current.first.item.type === "user_message" ? Date.parse(current.first.timestamp) : NaN;
    const anchor = (displayed ? current.lastDisplayed : current.last) ?? current.last;
    const endDate = new Date(end);
    out.set(anchor.seqStart, {
      at: formatMessageTimestamp(endDate, now),
      fullAt: formatFullTimestamp(endDate),
      took: Number.isFinite(start) && end >= start ? formatDuration(end - start) : "",
      messages: current.messages,
      ...(current.metrics?.length ? { metrics: current.metrics } : {}),
    });
  };
  for (const row of rows) {
    if (!row.turnId) continue;
    if (current && current.id !== row.turnId) {
      close(true);
      current = null;
    }
    current ??= { id: row.turnId, first: row, last: row, lastDisplayed: null, messages: [] };
    current.last = row;
    if (!displayed || displayed.has(row.seqStart)) current.lastDisplayed = row;
    if (row.turnMetrics?.length) current.metrics = row.turnMetrics;
    if (row.item.type === "assistant_message") current.messages.push(row.seqStart);
  }
  close(lastFinished);
  return out;
}

/** First observation wins so later model changes on the agent do not rewrite earlier turn footers. */
export function turnModels(limit = 512) {
  const history = new Map<string, { model: string; thinking: string; label: string }>();
  return (key: string, agent: { model?: string | null; thinking?: string | null }, label: string, metrics?: TurnFooter["metrics"]) => {
    let saved = history.get(key);
    if (!saved) {
      if (history.size >= limit) history.delete(history.keys().next().value!);
      saved = { model: agent.model || "", thinking: agent.thinking || "", label };
      history.set(key, saved);
    }
    if (saved.model === agent.model && !saved.label) saved.label = label;
    const model = metrics?.find(m => /^model$/i.test(m.label))?.value;
    const thinking = metrics?.find(m => /^(thinking|reasoning)( level| effort)?$/i.test(m.label))?.value;
    const matches = !model || model === saved.model || model === saved.label;
    return [model || saved.label || saved.model.split("/").pop(), thinking || (matches && saved.thinking)].filter(Boolean).join(" · ");
  };
}

/**
 * True when the timeline tail completed a context compaction with no subsequent model step yet.
 * Daemons such as Paseo's Pi adapter keep the pre-compaction `lastUsage.contextWindowUsedTokens`
 * until the next LLM request completes, so the composer gauge avoids showing a stale percentage.
 */
export function isContextCompacted(
  rows: readonly (TimelineRow | { row: { value: TimelineRow } })[],
): boolean {
  for (let i = rows.length - 1; i >= 0; i--) {
    const entry = rows[i]!;
    const row = "row" in entry ? entry.row.value : entry;
    const item = row.item as Record<string, unknown>;
    const type = item.type;
    if (type === "compaction") return item.status !== "loading";
    if (type === "assistant_message" || type === "tool_call" || type === "reasoning" || type === "error") return false;
  }
  return false;
}
