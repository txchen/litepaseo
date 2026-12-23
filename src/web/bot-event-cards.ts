import { isCompactCommand } from "../shared/dispatch-protocol.ts";
import {
  BOT_AUTO_COMPACT_MESSAGE_PREFIX,
  BOT_SCHEDULE_MESSAGE_PREFIX,
  type BotCompactionRecord,
  type BotScheduleRun,
  type BotThreadScheduleRun,
  type TimelineRow,
} from "../shared/wire.ts";
import { summarizeDispatchPreview } from "./dispatch-updates.ts";

export interface CompactionLinkState {
  status: "loading" | "completed";
  durationMs?: number;
}

export interface CompactEventCard {
  kind: "compact";
  auto: boolean;
  /** User-supplied focus text for manual /compact; empty for LitePaseo's default auto-compact prompt. */
  customInstructions: string;
  contextBefore?: number;
  contextAfter?: number | null;
  contextMax?: number | null;
  threshold?: number;
  durationMs?: number;
}

export interface ScheduleEventCard {
  kind: "schedule";
  name: string;
  cadence: string;
  outcome?: BotScheduleRun["outcome"];
  durationMs?: number;
  prompt: string;
  preview: string;
}

export type BotSystemEventCard = CompactEventCard | ScheduleEventCard;

export function formatTokenCount(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(tokens % 1_000_000 ? 1 : 0)}M`;
  return `${Math.round(tokens / 1000)}k`;
}

export function formatScheduleCadence(cron: string | undefined): string {
  const value = cron?.trim() ?? "";
  if (!value) return "";
  if (value.startsWith("@once")) return "One-time";
  const every = /^@every\s+(\S+)$/i.exec(value);
  if (every) return `Every ${every[1]}`;
  return value;
}

function promptPreview(text: string, max = 220): string {
  const compact = text.replace(/\s+/g, " ").trim();
  return compact.length > max ? compact.slice(0, max).trimEnd() + "…" : compact;
}

export function parseBotEventCard(
  item: Record<string, unknown>,
  scheduleRuns?: ReadonlyMap<string, BotThreadScheduleRun>,
  compactions?: ReadonlyMap<string, BotCompactionRecord>,
): BotSystemEventCard | null {
  if (item.type !== "user_message") return null;
  const text = typeof item.text === "string" ? item.text : "";
  const cid = typeof item.clientMessageId === "string" ? item.clientMessageId : "";
  const mid = typeof item.messageId === "string" ? item.messageId : "";

  const isAutoCompact = cid.startsWith(BOT_AUTO_COMPACT_MESSAGE_PREFIX) || mid.startsWith(BOT_AUTO_COMPACT_MESSAGE_PREFIX);
  if (isAutoCompact || isCompactCommand(text)) {
    const rawInstructions = text.trimStart().replace(/^\/compact\b/i, "").trim();
    const record = (cid ? compactions?.get(cid) : undefined) ?? (mid ? compactions?.get(mid) : undefined);
    const customInstructions = isAutoCompact && rawInstructions.startsWith("Preserve active dispatch IDs")
      ? ""
      : rawInstructions;
    return {
      kind: "compact",
      auto: isAutoCompact,
      customInstructions,
      ...(record ? {
        contextBefore: record.contextBefore,
        contextAfter: record.contextAfter,
        contextMax: record.contextMax,
        threshold: record.threshold,
        ...(record.completedAt && record.completedAt >= record.startedAt ? { durationMs: record.completedAt - record.startedAt } : {}),
      } : {}),
    };
  }

  const run = (cid ? scheduleRuns?.get(cid) : undefined) ?? (mid ? scheduleRuns?.get(mid) : undefined);
  const isScheduled = !!run || cid.startsWith(BOT_SCHEDULE_MESSAGE_PREFIX) || mid.startsWith(BOT_SCHEDULE_MESSAGE_PREFIX);
  if (isScheduled) {
    return {
      kind: "schedule",
      name: run?.scheduleName?.trim() || "",
      cadence: formatScheduleCadence(run?.cron),
      outcome: run?.outcome,
      ...(run?.endedAt && run.endedAt >= run.startedAt ? { durationMs: run.endedAt - run.startedAt } : {}),
      prompt: text.trim(),
      preview: promptPreview(text),
    };
  }
  return null;
}

/**
 * Links Paseo's `compaction` rows to their immediately preceding `/compact` `user_message` card
 * so the UI shows one card with live status and real duration instead of a card plus a divider.
 */
export function linkCompactionRows(
  rows: readonly (TimelineRow | { row: { value: TimelineRow } })[],
): { states: Map<number, CompactionLinkState>; absorbed: Set<number> } {
  const states = new Map<number, CompactionLinkState>();
  const absorbed = new Set<number>();
  let pending: { seq: number; startedAt: number } | null = null;
  for (const entry of rows) {
    const row = "row" in entry ? entry.row.value : entry;
    const item = row.item as Record<string, unknown>;
    const type = item.type;
    const ts = Date.parse(row.timestamp) || 0;
    if (type === "user_message") {
      const card = parseBotEventCard(item);
      pending = card?.kind === "compact" ? { seq: row.seqStart, startedAt: ts } : null;
    } else if (type === "compaction") {
      if (pending !== null) {
        absorbed.add(row.seqStart);
        if (item.status === "loading") {
          if (ts > 0 && (!pending.startedAt || ts < pending.startedAt)) pending.startedAt = ts;
          if (!states.has(pending.seq)) states.set(pending.seq, { status: "loading" });
        } else {
          const durationMs = pending.startedAt > 0 && ts >= pending.startedAt ? ts - pending.startedAt : undefined;
          states.set(pending.seq, { status: "completed", ...(durationMs ? { durationMs } : {}) });
        }
      }
    } else if (type === "assistant_message" || type === "tool_call" || type === "reasoning" || type === "error") {
      pending = null;
    }
  }
  return { states, absorbed };
}

export function summarizeOutlinePreview(preview: string): string | null {
  if (isCompactCommand(preview)) {
    return preview.includes("Preserve active dispatch IDs") ? "Auto-compact" : "Compact context";
  }
  return summarizeDispatchPreview(preview);
}
