import { LANES, laneOf, type AgentSummary, type Lane, type TimelineSnapshot, type WorkspaceSummary } from "../shared/wire.ts";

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
export type BoardCard = {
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
  parents: ReadonlyMap<string, string> = groupSubagents(cards).parents,
) {
  const needle = filters.query.trim().toLowerCase();
  const cutoff = now - (filters.doneWindow === "7d" ? 7 : 1) * 86_400_000;
  const hasActiveFilters = !!(needle || filters.hostId || filters.project || filters.label || filters.provider || filters.doneWindow !== "all");
  const lanes = LANES.map((lane) => ({ lane, cards: [] as BoardCard[], hidden: 0 }));
  const byLane = Object.fromEntries(lanes.map((column) => [column.lane, column])) as Record<Lane, (typeof lanes)[number]>;
  const matched: BoardCard[] = [];
  for (const card of cards) {
    const { agent: a, workspace: w, project } = card;
    if ((filters.hostId && a.hostId !== filters.hostId) ||
        (filters.project && project !== filters.project) ||
        (filters.label && !w?.labels?.includes(filters.label)) ||
        (filters.provider && a.provider !== filters.provider) ||
        (a.state === "done" && filters.doneWindow !== "all" && !(a.activityAt > 0 && a.activityAt >= cutoff)) ||
        (needle && ![a.title, project, w?.name, w?.branch, a.provider, a.model, a.cwd, card.hostLabel, ...(w?.labels ?? [])]
          .some((value) => value?.toLowerCase().includes(needle)))) {
      byLane[laneOf(a.state)].hidden++;
    } else matched.push(card);
  }
  const nested = hideSettled ? nestedKeys(matched, parents) : new Set<string>();
  for (const card of matched) if (!nested.has(card.agent.key)) byLane[laneOf(card.agent.state)].cards.push(card);
  const compare = compareCards(sort);
  for (const lane of lanes) lane.cards.sort(compare);
  return { lanes, matching: matched.length, hidden: cards.length - matched.length, hasActiveFilters };
}

export function conversationSnippet(snapshot: TimelineSnapshot) {
  let prompt = "", reply = "";
  for (const { item } of snapshot.rows) {
    if (typeof item.text !== "string" || !item.text.trim()) continue;
    if (item.type === "user_message" && !prompt) prompt = item.text;
    if (item.type === "assistant_message") reply = item.text;
  }
  return { prompt, reply, hasOlder: snapshot.hasOlder };
}
export type ConversationSnippet = ReturnType<typeof conversationSnippet>;
