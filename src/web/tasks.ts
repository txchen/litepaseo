import {
  AGENT_STATE_PRIORITY,
  type AgentState,
  type AgentSummary,
  type BoardCard,
  type BotDispatch,
  type BotThread,
  type WorkspaceSummary,
} from "../shared/wire.ts";
import { formatElapsed } from "./elapsed.ts";

export type TaskLiveTone = "attention" | "running" | "waiting" | "error" | "unread" | "idle";

export interface TaskLiveStatus {
  state: AgentState;
  label: string;
  tone: TaskLiveTone;
  waitingCount?: number;
  turnStartedAt?: number | null;
  diffStat?: { additions: number; deletions: number } | null;
  pullRequest?: WorkspaceSummary["pullRequest"];
}

/**
 * Reorder or move a task card to `targetColumn`, placed immediately before `beforeCardId`
 * (when provided and in `targetColumn`) or at the end of `targetColumn`.
 * Returns `null` when the move would not change the card's column or order within that column.
 */
export function moveCard(
  cards: readonly BoardCard[],
  cardId: string,
  targetColumn: BoardCard["column"],
  beforeCardId?: string | null,
  now = Date.now(),
): BoardCard[] | null {
  const fromIndex = cards.findIndex((c) => c.id === cardId);
  if (fromIndex < 0) return null;
  const source = cards[fromIndex];
  if (beforeCardId === cardId && source.column === targetColumn) return null;
  const before = beforeCardId && beforeCardId !== cardId ? beforeCardId : null;

  const rest = cards.filter((c) => c.id !== cardId);
  const moved: BoardCard = source.column === targetColumn
    ? source
    : { ...source, column: targetColumn, updatedAt: now };

  let insertAt = rest.length;
  if (before) {
    const idx = rest.findIndex((c) => c.id === before && c.column === targetColumn);
    if (idx >= 0) insertAt = idx;
  } else {
    let lastInColumn = -1;
    for (let i = 0; i < rest.length; i++) {
      if (rest[i].column === targetColumn) lastInColumn = i;
    }
    insertAt = lastInColumn >= 0 ? lastInColumn + 1 : rest.length;
  }

  const next = [...rest.slice(0, insertAt), moved, ...rest.slice(insertAt)];

  // No-op check: same column and identical relative order within targetColumn.
  if (source.column === targetColumn) {
    const oldOrder = cards.filter((c) => c.column === targetColumn).map((c) => c.id);
    const newOrder = next.filter((c) => c.column === targetColumn).map((c) => c.id);
    if (oldOrder.length === newOrder.length && oldOrder.every((id, i) => id === newOrder[i])) {
      return null;
    }
  }
  return next;
}

/** Moves a card up (-1) or down (+1) within its current column. Returns `null` at boundaries. */
export function shiftCardInColumn(cards: readonly BoardCard[], cardId: string, delta: -1 | 1): BoardCard[] | null {
  const source = cards.find((c) => c.id === cardId);
  if (!source) return null;
  const sameCol = cards.filter((c) => c.column === source.column);
  const index = sameCol.findIndex((c) => c.id === cardId);
  const target = index + delta;
  if (index < 0 || target < 0 || target >= sameCol.length) return null;
  const beforeId = delta < 0 ? sameCol[target].id : (sameCol[target + 1]?.id ?? null);
  return moveCard(cards, cardId, source.column, beforeId);
}

/** Case-insensitive search across title, description and tags, combined with an optional tag filter. */
export function filterCards(cards: readonly BoardCard[], query: string, tag: string): BoardCard[] {
  const q = query.trim().toLowerCase();
  const t = tag.trim().toLowerCase();
  if (!q && !t) return [...cards];
  return cards.filter((card) => {
    if (t && !card.tags?.some((item) => item.toLowerCase() === t)) return false;
    if (!q) return true;
    const haystack = [card.title, card.description ?? "", ...(card.tags ?? [])].join(" ").toLowerCase();
    return haystack.includes(q);
  });
}

/** A plain-text snippet of the Markdown description for board cards. */
export function cardExcerpt(card: BoardCard): string {
  return (card.description ?? "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/[#>*_`~[\]()|-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 160);
}

/** Live status for a linked conversation agent (plus optional workspace diff/PR). */
export function agentLiveStatus(agent: AgentSummary, workspace?: WorkspaceSummary): TaskLiveStatus {
  const state: AgentState = agent.state === "done" && agent.unread ? "unread" : agent.state;
  const diffStat = workspace?.diffStat ?? null;
  const pullRequest = workspace?.pullRequest;
  if (state === "needs_input") return { state, label: "Needs you", tone: "attention", diffStat, pullRequest };
  if (state === "failed") return { state, label: "Failed", tone: "error", diffStat, pullRequest };
  if (state === "running") {
    return { state, label: "Running", tone: "running", turnStartedAt: agent.turnStartedAt, diffStat, pullRequest };
  }
  if (state === "waiting") {
    const waitingCount = agent.waitingOn ?? 0;
    return {
      state,
      label: waitingCount > 0 ? `Waiting · ${waitingCount}` : "Waiting",
      tone: "waiting",
      waitingCount,
      diffStat,
      pullRequest,
    };
  }
  if (state === "unread") return { state, label: "Unread", tone: "unread", diffStat, pullRequest };
  return { state: "done", label: "Idle", tone: "idle", diffStat, pullRequest };
}

/** Live status aggregated for a linked Bot thread across its agents and active waiting dispatches. */
export function botThreadLiveStatus(
  workspaceId: string,
  agents: readonly AgentSummary[],
  waitingDispatches: readonly BotDispatch[],
  thread?: BotThread,
): TaskLiveStatus {
  let state: AgentState = thread?.unread ? "unread" : "done";
  let waitingCount = 0;
  let dispatchAttention = false;
  for (const d of waitingDispatches) {
    if (d.botWorkspaceId !== workspaceId) continue;
    waitingCount++;
    if (d.state === "needs_input") dispatchAttention = true;
  }
  if (waitingCount > 0) {
    const dispatchState: AgentState = dispatchAttention ? "needs_input" : "waiting";
    if (AGENT_STATE_PRIORITY[dispatchState] < AGENT_STATE_PRIORITY[state]) state = dispatchState;
  }
  let turnStartedAt: number | null = null;
  for (const a of agents) {
    if (a.workspaceId !== workspaceId) continue;
    const effective: AgentState = a.state === "done" && a.unread ? "unread" : a.state;
    if (AGENT_STATE_PRIORITY[effective] < AGENT_STATE_PRIORITY[state]) state = effective;
    if (a.state === "running" && typeof a.turnStartedAt === "number") {
      if (turnStartedAt === null || a.turnStartedAt < turnStartedAt) turnStartedAt = a.turnStartedAt;
    }
  }
  if (state === "needs_input") return { state, label: "Needs input", tone: "attention", waitingCount };
  if (state === "failed") return { state, label: "Failed", tone: "error", waitingCount };
  if (state === "running") return { state, label: "Running", tone: "running", waitingCount, turnStartedAt };
  if (state === "waiting") {
    return {
      state,
      label: waitingCount > 0 ? `Waiting · ${waitingCount}` : "Waiting",
      tone: "waiting",
      waitingCount,
    };
  }
  if (state === "unread") return { state, label: "Unread", tone: "unread", waitingCount };
  return { state: "done", label: "Idle", tone: "idle", waitingCount };
}

/** Formats live status text, appending mm:ss elapsed time when running with a known start timestamp. */
export function formatLiveStatus(status: TaskLiveStatus, now: number): string {
  if (status.state === "running" && status.turnStartedAt) {
    const elapsed = formatElapsed(now - status.turnStartedAt);
    if (elapsed) return `${status.label} · ${elapsed}`;
  }
  return status.label;
}
