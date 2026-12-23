import { isCompactCommand } from "../shared/dispatch-protocol.ts";
import {
  BOT_AUTO_COMPACT_MESSAGE_PREFIX,
  BOT_SCHEDULE_MESSAGE_PREFIX,
  type BotScheduleRun,
  type BotThreadScheduleRun,
  type TimelineRow,
} from "../shared/wire.ts";
import { summarizeDispatchPreview } from "./dispatch-updates.ts";

export interface CompactEventCard {
  kind: "compact";
  auto: boolean;
  instructions: string;
}

export interface ScheduleEventCard {
  kind: "schedule";
  name: string;
  cadence: string;
  outcome?: BotScheduleRun["outcome"];
  prompt: string;
  preview: string;
}

export type BotSystemEventCard = CompactEventCard | ScheduleEventCard;

export function formatScheduleCadence(cron: string | undefined): string {
  const value = cron?.trim() ?? "";
  if (!value) return "";
  if (value.startsWith("@once")) return "One-time";
  const every = /^@every\s+(\S+)$/i.exec(value);
  if (every) return `Every ${every[1]}`;
  return value;
}

function promptPreview(text: string, max = 140): string {
  const compact = text.replace(/\s+/g, " ").trim();
  return compact.length > max ? compact.slice(0, max).trimEnd() + "…" : compact;
}

export function parseBotEventCard(
  item: Record<string, unknown>,
  scheduleRuns?: ReadonlyMap<string, BotThreadScheduleRun>,
): BotSystemEventCard | null {
  if (item.type !== "user_message") return null;
  const text = typeof item.text === "string" ? item.text : "";
  const cid = typeof item.clientMessageId === "string" ? item.clientMessageId : "";
  const mid = typeof item.messageId === "string" ? item.messageId : "";

  const isAutoCompact = cid.startsWith(BOT_AUTO_COMPACT_MESSAGE_PREFIX) || mid.startsWith(BOT_AUTO_COMPACT_MESSAGE_PREFIX);
  if (isAutoCompact || isCompactCommand(text)) {
    return {
      kind: "compact",
      auto: isAutoCompact,
      instructions: text.trimStart().replace(/^\/compact\b/i, "").trim(),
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
      prompt: text.trim(),
      preview: promptPreview(text),
    };
  }
  return null;
}

/**
 * Links Paseo's `compaction` rows to their immediately preceding `/compact` `user_message` card
 * so the UI shows a single clean card with live status instead of a card plus a duplicate divider.
 */
export function linkCompactionRows(
  rows: readonly (TimelineRow | { row: { value: TimelineRow } })[],
): { states: Map<number, "loading" | "completed">; absorbed: Set<number> } {
  const states = new Map<number, "loading" | "completed">();
  const absorbed = new Set<number>();
  let pendingCompactSeq: number | null = null;
  for (const entry of rows) {
    const row = "row" in entry ? entry.row.value : entry;
    const item = row.item as Record<string, unknown>;
    const type = item.type;
    if (type === "user_message") {
      const card = parseBotEventCard(item);
      pendingCompactSeq = card?.kind === "compact" ? row.seqStart : null;
    } else if (type === "compaction") {
      if (pendingCompactSeq !== null) {
        absorbed.add(row.seqStart);
        states.set(pendingCompactSeq, item.status === "loading" ? "loading" : "completed");
      }
    } else if (type === "assistant_message" || type === "tool_call" || type === "reasoning" || type === "error") {
      pendingCompactSeq = null;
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
