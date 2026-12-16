import { LANES, laneOf, type AgentSummary, type Lane, type ArchivedWorkspaceSummary, type TimelinePage, type WorkspaceSummary } from "../shared/wire.ts";

export const DONE_WINDOWS = ["all", "24h", "7d"] as const;
export const BOARD_SORTS = ["recent", "oldest", "project", "title", "context"] as const;
export type DoneWindow = (typeof DONE_WINDOWS)[number];
export type BoardSort = (typeof BOARD_SORTS)[number];
export interface BoardFilters {
  query: string;
  hostId: string;
  project: string;
  label: string;
  provider: string;
  doneWindow: DoneWindow;
}
export const defaultBoardFilters = (): BoardFilters => ({ query: "", hostId: "", project: "", label: "", provider: "", doneWindow: "all" });
export type BoardLane = Lane | "archived";
export type BoardCard = {
  archived?: ArchivedWorkspaceSummary;
  agent: AgentSummary;
  workspace?: WorkspaceSummary;
  project: string;
  hostLabel?: string;
};
export type PermissionResponse = Record<string, unknown>;

export function boardCard(agent: AgentSummary, workspace?: WorkspaceSummary, hostLabel?: string): BoardCard {
  return { agent, workspace, project: workspace?.project || agent.project, hostLabel };
}

export function contextUsage({ contextUsed: used, contextMax: max }: Pick<AgentSummary, "contextUsed" | "contextMax">) {
  if (!used || !max || used < 0 || max < 0 || !Number.isFinite(used) || !Number.isFinite(max)) return null;
  const ratio = used / max;
  const tone = ratio > 0.90 ? "danger" : ratio >= 0.70 ? "warning" : "normal";
  return { used, max, ratio, tone, percent: Math.round(ratio * 100) };
}

const collator = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });
const byName = collator.compare;
const sortedNames = (names: Set<string>) => [...names].filter(Boolean).sort(byName);
export function boardOptions(cards: readonly BoardCard[]) {
  const projects = new Set<string>(), labels = new Set<string>(), providers = new Set<string>();
  for (const { agent, project, workspace } of cards) {
    projects.add(project);
    providers.add(agent.provider);
    for (const label of workspace?.labels ?? []) labels.add(label);
  }
  return { projects: sortedNames(projects), labels: sortedNames(labels), providers: sortedNames(providers) };
}

/** Parent identity is scoped to the daemon, not the workspace (or another host with the same id). */
export function groupSubagents(cards: readonly BoardCard[], hostByServer?: ReadonlyMap<string, string>) {
  const byIdentity = new Map(cards.map((card) => [`${card.agent.hostId}:${card.agent.id}`, card]));
  const children = new Map<string, BoardCard[]>(), parents = new Map<string, string>();
  for (const card of cards) {
    const a = card.agent;
    const host = a.parentServerId ? hostByServer?.get(a.parentServerId) : a.hostId;
    const parent = host && a.parentAgentId && byIdentity.get(`${host}:${a.parentAgentId}`);
    if (!parent || parent === card) continue;
    const key = parent.agent.key;
    const list = children.get(key);
    if (list) list.push(card);
    else children.set(key, [card]);
    parents.set(a.key, key);
  }
  for (const list of children.values()) list.sort(compareCards("recent"));
  return { children, parents };
}

function compareCards(sort: BoardSort) {
  return (a: BoardCard, b: BoardCard) => {
    const recent = b.agent.activityAt - a.agent.activityAt;
    let order = recent;
    if (sort === "oldest") order = -recent;
    else if (sort === "project") order = byName(a.project, b.project) || recent;
    else if (sort === "title") order = byName(a.agent.title || "Untitled session", b.agent.title || "Untitled session") || recent;
    else if (sort === "context") order = (contextUsage(b.agent)?.ratio ?? 0) - (contextUsage(a.agent)?.ratio ?? 0) || recent;
    return order || (a.agent.key < b.agent.key ? -1 : a.agent.key > b.agent.key ? 1 : 0);
  };
}

/** A nested card must have a visible ancestor. Leave malformed cyclic relationships in lanes. */
function nestedKeys(matched: readonly BoardCard[], parents: ReadonlyMap<string, string>) {
  const keys = new Set(matched.map(({ agent }) => agent.key));
  const candidates = new Map<string, string>();
  for (const { agent: a } of matched) {
    const parent = parents.get(a.key);
    if (parent && keys.has(parent) && (a.state === "done" || a.state === "unread")) candidates.set(a.key, parent);
  }
  const nested = new Set<string>(), checked = new Set<string>();
  for (const key of candidates.keys()) {
    if (checked.has(key)) continue;
    const path = new Set<string>();
    let cursor = key;
    while (candidates.has(cursor) && !checked.has(cursor) && !path.has(cursor)) {
      path.add(cursor);
      cursor = candidates.get(cursor)!;
    }
    const canNest = !candidates.has(cursor) || nested.has(cursor);
    for (const child of path) {
      checked.add(child);
      if (canNest) nested.add(child);
    }
  }
  return nested;
}

export function deriveBoard(
  cards: readonly BoardCard[], filters: BoardFilters, sort: BoardSort, hideSettled: boolean, now: number,
  parents: ReadonlyMap<string, string> = groupSubagents(cards).parents, showArchived = false,
) {
  const needle = filters.query.trim().toLowerCase();
  const cutoff = now - (filters.doneWindow === "7d" ? 7 : 1) * 86_400_000;
  const hasActiveFilters = !!(needle || filters.hostId || filters.project || filters.label || filters.provider || filters.doneWindow !== "all");
  const ids: BoardLane[] = [...LANES];
  if (showArchived) ids.push("archived");
  const lanes = ids.map((lane) => ({ lane, cards: [] as BoardCard[], hidden: 0 }));
  const byLane = Object.fromEntries(lanes.map((column) => [column.lane, column])) as Record<BoardLane, (typeof lanes)[number]>;
  const matched: BoardCard[] = [];
  for (const card of cards) {
    const { agent: a, workspace: w, project } = card;
    if ((filters.hostId && a.hostId !== filters.hostId) ||
        (filters.project && project !== filters.project) ||
        (filters.label && !w?.labels?.includes(filters.label)) ||
        (filters.provider && a.provider !== filters.provider) ||
        (!card.archived && a.state === "done" && filters.doneWindow !== "all" && !(a.activityAt > 0 && a.activityAt >= cutoff)) ||
        (needle && ![a.title, project, w?.name, w?.branch, a.provider, a.model, a.cwd, card.hostLabel, ...(w?.labels ?? [])]
          .some((value) => value?.toLowerCase().includes(needle)))) {
      byLane[card.archived ? "archived" : laneOf(a.state)].hidden++;
    } else matched.push(card);
  }
  const nested = hideSettled ? nestedKeys(matched, parents) : new Set<string>();
  for (const card of matched) if (!nested.has(card.agent.key)) byLane[card.archived ? "archived" : laneOf(card.agent.state)].cards.push(card);
  const compare = compareCards(sort);
  for (const lane of lanes) lane.cards.sort(compare);
  return { lanes, matching: matched.length, hidden: cards.length - matched.length, hasActiveFilters };
}

export function archivedAgent(item: ArchivedWorkspaceSummary): AgentSummary {
  return {
    key: item.hostId + ":" + item.id, id: item.id, hostId: item.hostId, workspaceId: item.workspaceId,
    title: item.name, activityAt: Date.parse(item.archivedAt) || 0, project: item.project, provider: item.provider,
    status: "archived", state: "done", cwd: item.cwd ?? "", projectKey: null, lastError: null,
    unread: false, attention: false, pendingPermissions: [],
  };
}

export function navigable(lanes: ReturnType<typeof deriveBoard>["lanes"], collapsed?: Set<string>) {
  return lanes.filter(({ cards, lane }) => cards.length && !collapsed?.has(lane));
}

type Message = { seq: number; user: boolean; text: string; timestamp: string };
export function conversationSnippet(page: TimelinePage, current?: ConversationSnippet): ConversationSnippet {
  if (current && current.epoch !== page.epoch) throw new Error("History changed");
  const messages: Message[] = [];
  const seen = new Set(current?.messages.map(m => m.seq));
  for (const { item, seqStart, timestamp } of page.rows) {
    const user = item.type === "user_message";
    if (!user && item.type !== "assistant_message") continue;
    if (seqStart != null && seen.has(seqStart)) continue;
    let text = typeof item.text === "string" ? item.text : "";
    if (item.images?.length || item.imageUrls?.length) text += "\n\n[Image — open session to view]";
    if (!text.trim()) continue;
    seen.add(seqStart);
    messages.push({ seq: seqStart, user, text, timestamp });
  }
  if (current) messages.push(...current.messages);
  const prompt = messages.find(m => m.user)?.text;
  const last = messages.findLast(m => m.user)?.text;
  const cursor = page.startCursor ?? { epoch: page.epoch, seq: page.rows[0]?.seqStart };
  return { messages, prompt, last: last !== prompt ? last : undefined, reply: messages.findLast(m => !m.user)?.text,
    epoch: page.epoch, cursor, hasOlder: page.hasOlder && cursor.seq != null && cursor.seq !== current?.cursor.seq };
}
export interface ConversationSnippet {
  messages: Message[];
  prompt?: string;
  last?: string;
  reply?: string;
  epoch: string;
  cursor: NonNullable<TimelinePage["startCursor"]>;
  hasOlder: boolean;
}

export const densities = ["Standard", "Compact", "Full"];
export const widths = ["Default", "Compact", "Wide"];
export const preset = (options: string[], value?: string | null) => value && options.includes(value) ? value : options[0];

export function highlightParts(value: string, query: string) {
  const needle = query.trim();
  return needle ? value.split(new RegExp("(" + needle.replace(/[.*+?^$(){}|[\]\\]/g, "\\$&") + ")", "iu")) : [value];
}

export function tokenBreakdown(metrics: AgentSummary["sessionMetrics"]) {
  const values = ["Input", "Cached", "Output"].map((label, i) => {
    const metric = metrics?.find(m => [/^(?:uncached )?input(?: tokens)?$/, /^(?:cache(?:d| read)?)(?: input)?(?: tokens)?$/, /^output(?: tokens)?$/][i].test(m.label.toLowerCase()));
    const match = metric?.value.replaceAll(",", "").match(/^\s*(\d+(?:\.\d+)?)\s*([km])?(?:\s*tokens)?\s*$/i);
    return { label, value: match ? Number(match[1]) * (match[2] ? match[2].toLowerCase() === "k" ? 1000 : 1000000 : 1) : 0 };
  });
  const total = values.reduce((sum, m) => sum + m.value, 0);
  return total && Number.isFinite(total) ? values.map(m => ({ ...m, percent: 100 * m.value / total })) : [];
}
