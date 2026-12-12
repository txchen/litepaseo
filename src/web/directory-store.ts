import { shallowRef } from "vue";
import { OrderedIndex } from "../shared/ordered-index.ts";
import { WeightedIndex } from "../shared/weighted-index.ts";
import { LANES, laneOf, type AgentState, type Change, type EmptyProjectSummary, type Lane } from "../shared/wire.ts";

/** Sidebar geometry: fixed pitches keep scroll offsets computable without measuring. */
export const GROUP_PITCH = 36;
// Touch screens get taller rows (finger targets); pointer devices get Paseo's compact rows.
export const AGENT_PITCH = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches ? 44 : 36;

/** What the directory views need from an item: agents and workspaces both fit. */
export interface DirectoryItem {
  key: string;
  hostId: string;
  project: string;
  projectId?: string;
  activityAt: number;
  attention: boolean;
  state?: AgentState;
  status?: string;
  /** Workspaces only: pinned items lead their project. */
  pinnedAt?: number;
}

const byKey = (a: DirectoryItem, b: DirectoryItem) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
/** Most recently used first: by when the latest turn ended, so running turns do not reshuffle. */
export function compareAgents(a: DirectoryItem, b: DirectoryItem) {
  return b.activityAt - a.activityAt || byKey(a, b);
}
/** Pinned first (in the order they were pinned), then most recently used. */
export function comparePinnedFirst(a: DirectoryItem, b: DirectoryItem) {
  const pa = a.pinnedAt ?? 0,
    pb = b.pinnedAt ?? 0;
  if (pa || pb) {
    if (!pa) return 1;
    if (!pb) return -1;
    return pa - pb || byKey(a, b);
  }
  return compareAgents(a, b);
}

export interface ProjectGroup<T extends DirectoryItem = DirectoryItem> {
  key: string;
  name: string;
  items: OrderedIndex<T>;
  /** Recency order regardless of pinning, for the group's own position. */
  byRecency: OrderedIndex<T> | null;
  /** activityAt of the group's most recent member; the group's sort key. */
  recent: number;
  pinnedAt?: number;
  pinRanks?: Map<number, number>;
  /** Members per state, so a collapsed project can show what it hides. */
  attention: number;
  failed: number;
  running: number;
  waiting: number;
  unread: number;
  /** Members per host: the project row names the machine(s) it lives on. O(1) per change. */
  hosts: Map<string, number>;
  /** Daemon projects in this group that currently have zero active workspaces. */
  emptyProjects?: Map<string, EmptyProjectSummary>;
}

/** The most urgent state a project holds (Paseo's order for collapsed projects). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function groupState(group: ProjectGroup<any>): AgentState {
  if (group.attention) return "needs_input";
  if (group.failed) return "failed";
  if (group.running) return "running";
  if (group.waiting) return "waiting";
  if (group.unread) return "unread";
  return "done";
}

export type SidebarRow<T extends DirectoryItem = DirectoryItem> =
  | { kind: "group"; key: string; top: number; group: ProjectGroup<T>; collapsed: boolean }
  | { kind: "item"; key: string; top: number; item: T };

/**
 * One project row per host: the same project name on two machines is two projects (separate
 * checkouts, separate daemons), so they are never merged.
 */
export const groupKey = (item: DirectoryItem) => `${item.hostId}\n${item.project.toLowerCase()}`;
const emptyGroupKey = (project: EmptyProjectSummary) => `${project.hostId}\n${project.name.toLowerCase()}`;
// One shared collator: localeCompare with options builds a collator per call.
const collator = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });
/** Most recently used project first; name and key keep the order total and stable. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const compareGroups = (a: ProjectGroup<any>, b: ProjectGroup<any>) =>
  ((a.pinnedAt || b.pinnedAt) ? (!a.pinnedAt ? 1 : !b.pinnedAt ? -1 : a.pinnedAt - b.pinnedAt || collator.compare(a.key, b.key)) : 0) || b.recent - a.recent || collator.compare(a.name, b.name) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);

const stateOf = (item: DirectoryItem): AgentState =>
  item.state ?? (item.status === "running" ? "running" : "done");

/**
 * One presentation of a set of items: a flat order, project groups and task-board lanes.
 * Adding or removing an item costs O(log n + log groups); reading a window costs
 * O(window · log n).
 */
class View<T extends DirectoryItem> {
  // Allocate only when a status view is opened; thereafter maintain it with each delta.
  private byStatus?: Map<AgentState, OrderedIndex<T>>;
  statuses() {
    if (!this.byStatus) {
      const order: AgentState[] = ["needs_input", "failed", "running", "waiting", "unread", "done"];
      this.byStatus = new Map(order.map(state => [state, new OrderedIndex<T>(this.compare)]));
      for (const item of this.flat.range(0, this.size)) this.byStatus.get(stateOf(item))!.insert(item);
    }
    return this.byStatus;
  }
  readonly flat: OrderedIndex<T>;
  readonly groups = new Map<string, ProjectGroup<T>>();
  readonly index = new WeightedIndex<ProjectGroup<T>>(compareGroups);
  readonly lanes: Map<Lane, OrderedIndex<T>>;
  /** Items in this view that need the user. */
  waiting = 0;
  private readonly compare: (a: T, b: T) => number;
  private readonly isCollapsed: (key: string) => boolean;

  private readonly pinRank: (item: T) => number;
  private readonly emptyPinRank: (project: EmptyProjectSummary) => number;
  constructor(
    compare: (a: T, b: T) => number,
    isCollapsed: (key: string) => boolean,
    pinRank: (item: T) => number,
    emptyPinRank: (project: EmptyProjectSummary) => number,
  ) {
    this.pinRank = pinRank;
    this.emptyPinRank = emptyPinRank;
    this.compare = compare;
    this.isCollapsed = isCollapsed;
    this.flat = new OrderedIndex<T>(compare);
    this.lanes = new Map(LANES.map((l) => [l, new OrderedIndex<T>(compareAgents)]));
  }

  get size() {
    return this.flat.size;
  }

  weight(group: ProjectGroup<T>) {
    return GROUP_PITCH + (this.isCollapsed(group.key) ? 0 : group.items.size * AGENT_PITCH);
  }

  add(item: T) {
    this.flat.insert(item);
    this.byStatus?.get(stateOf(item))?.insert(item);
    this.lanes.get(laneOf(stateOf(item)))!.insert(item);
    const key = groupKey(item);
    let group = this.groups.get(key);
    if (group) this.index.remove(group); // its sort key may change below
    else {
      group = {
        key,
        name: item.project,
        items: new OrderedIndex<T>(this.compare),
        byRecency: this.compare === compareAgents ? null : new OrderedIndex<T>(compareAgents),
        recent: 0,
        attention: 0,
        failed: 0,
        running: 0,
        waiting: 0,
        unread: 0,
        hosts: new Map(),
      };
      this.groups.set(key, group);
    }
    group.items.insert(item);
    group.byRecency?.insert(item);
    this.count(group, item, 1);
    this.reinsert(group);
  }

  remove(item: T) {
    if (!this.flat.remove(item)) return;
    this.byStatus?.get(stateOf(item))?.remove(item);
    this.lanes.get(laneOf(stateOf(item)))!.remove(item);
    const group = this.groups.get(groupKey(item));
    if (!group) return;
    this.index.remove(group);
    group.items.remove(item);
    group.byRecency?.remove(item);
    this.count(group, item, -1);
    if (group.items.size || group.emptyProjects?.size) this.reinsert(group);
    else this.groups.delete(group.key);
  }

  addEmptyProject(project: EmptyProjectSummary) {
    const key = emptyGroupKey(project);
    let group = this.groups.get(key);
    if (group) this.index.remove(group);
    else {
      group = {
        key,
        name: project.name,
        items: new OrderedIndex<T>(this.compare),
        byRecency: this.compare === compareAgents ? null : new OrderedIndex<T>(compareAgents),
        recent: 0,
        attention: 0,
        failed: 0,
        running: 0,
        waiting: 0,
        unread: 0,
        hosts: new Map(),
      };
      this.groups.set(key, group);
    }
    const existing = group.emptyProjects?.get(project.key);
    if (existing) this.countEmpty(group, existing, -1);
    (group.emptyProjects ??= new Map()).set(project.key, project);
    this.countEmpty(group, project, 1);
    this.reinsert(group);
  }

  removeEmptyProject(project: EmptyProjectSummary) {
    const group = this.groups.get(emptyGroupKey(project));
    if (!group || !group.emptyProjects?.has(project.key)) return;
    this.index.remove(group);
    group.emptyProjects.delete(project.key);
    this.countEmpty(group, project, -1);
    if (group.items.size || group.emptyProjects.size) this.reinsert(group);
    else this.groups.delete(group.key);
  }

  refresh(key: string) {
    const group = this.groups.get(key);
    if (group) this.index.reweigh(group, this.weight(group));
  }

  clear() {
    this.flat.clear();
    this.byStatus = undefined;
    this.groups.clear();
    this.index.clear();
    for (const lane of this.lanes.values()) lane.clear();
    this.waiting = 0;
  }

  rows(top: number, height: number): SidebarRow<T>[] {
    const out: SidebarRow<T>[] = [];
    const end = top + height;
    const located = this.index.locate(Math.max(0, top));
    if (!located) return out;
    let rank = located.rank,
      start = located.start;
    while (start < end) {
      const group = this.index.at(rank++);
      if (!group) break;
      const collapsed = this.isCollapsed(group.key);
      if (start + GROUP_PITCH > top)
        out.push({ kind: "group", key: "g:" + group.key, top: start, group, collapsed });
      if (!collapsed) {
        const body = start + GROUP_PITCH;
        const first = Math.max(0, Math.floor((top - body) / AGENT_PITCH));
        const last = Math.min(group.items.size, Math.ceil((end - body) / AGENT_PITCH));
        if (last > first)
          group.items.range(first, last - first).forEach((item, i) =>
            out.push({ kind: "item", key: item.key, top: body + (first + i) * AGENT_PITCH, item }),
          );
      }
      start += this.weight(group);
    }
    return out;
  }

  private reinsert(group: ProjectGroup<T>) {
    group.recent = (group.byRecency ?? group.items).at(0)?.activityAt ?? 0;
    this.index.insert(group, this.weight(group));
  }

  private countPin(group: ProjectGroup<T>, rank: number, delta: number) {
    if (!rank) return;
    const ranks = (group.pinRanks ??= new Map());
    const count = (ranks.get(rank) ?? 0) + delta;
    if (count > 0) ranks.set(rank, count);
    else ranks.delete(rank);
    group.pinnedAt = ranks.size ? Math.min(...ranks.keys()) : 0;
  }

  private countHost(group: ProjectGroup<T>, hostId: string, delta: number) {
    const onHost = (group.hosts.get(hostId) ?? 0) + delta;
    if (onHost > 0) group.hosts.set(hostId, onHost);
    else group.hosts.delete(hostId);
  }

  private countEmpty(group: ProjectGroup<T>, project: EmptyProjectSummary, delta: number) {
    this.countPin(group, this.emptyPinRank(project), delta);
    this.countHost(group, project.hostId, delta);
  }

  private count(group: ProjectGroup<T>, item: T, delta: number) {
    this.countPin(group, this.pinRank(item), delta);
    this.countHost(group, item.hostId, delta);
    if (item.attention) {
      group.attention += delta;
      this.waiting += delta;
    }
    const state = stateOf(item);
    if (state === "failed") group.failed += delta;
    else if (state === "running") group.running += delta;
    else if (state === "waiting") group.waiting += delta;
    else if (state === "unread") group.unread += delta;
  }
}

export type CollectionMessage<T> =
  | { type: "snapshot"; generation: string; seq: number; items: T[] }
  | { type: "changes"; generation: string; seq: number; changes: Change<T>[] };

/**
 * Browser replica of one BFF collection (agents or workspaces). Every change is applied
 * incrementally to the full view, to its host's view and, while searching, to the matching
 * view, so switching hosts is O(1) and nothing rescans the directory per update.
 */
export class DirectoryStore<T extends DirectoryItem = DirectoryItem> {
  generation = "";
  seq = -1;
  emptyGeneration = "";
  emptySeq = -1;
  private projectPins: Record<string, number> = {};
  private readonly pinRank = (item: T) => item.projectId ? this.projectPins[JSON.stringify([item.hostId, item.projectId])] ?? 0 : 0;
  private readonly emptyPinRank = (p: EmptyProjectSummary) => this.projectPins[JSON.stringify([p.hostId, p.projectId])] ?? 0;
  setProjectPins(pins: Record<string, number>) {
    this.projectPins = pins;
    this.all.clear();
    for (const view of this.byHost.values()) view.clear();
    this.filtered = null;
    for (const item of this.byKey.values()) { this.all.add(item); this.hostView(item.hostId).add(item); }
    for (const project of this.emptyByKey.values()) { this.all.addEmptyProject(project); this.hostView(project.hostId).addEmptyProject(project); }
    if (this.predicate) this.rebuildFiltered();
    this.version.value++;
  }
  private readonly byKey = new Map<string, T>();
  private readonly emptyByKey = new Map<string, EmptyProjectSummary>();
  private readonly collapsed: Set<string>;
  private readonly compare: (a: T, b: T) => number;
  private readonly all: View<T>;
  private readonly byHost = new Map<string, View<T>>();
  private host: string | null = null;
  private filtered: View<T> | null = null;
  private predicate: ((item: T) => boolean) | null = null;
  private emptyPredicate: ((project: EmptyProjectSummary) => boolean) | null = null;
  private readonly persist: (collapsed: string[]) => void;
  /** Secondary indexes (e.g. agents by workspace and by parent), each bucket in recency order. */
  private readonly indexOf: ((item: T) => string | null | (string | null)[]) | null;
  private readonly buckets = new Map<string, OrderedIndex<T>>();
  /** Bumped once per applied message or view change; the only reactive dependency views take. */
  readonly version = shallowRef(0);

  constructor(
    options: {
      collapsed?: Iterable<string>;
      persist?: (collapsed: string[]) => void;
      compare?: (a: T, b: T) => number;
      indexBy?: (item: T) => string | null | (string | null)[];
    } = {},
  ) {
    this.collapsed = new Set(options.collapsed);
    this.persist = options.persist ?? (() => {});
    this.compare = options.compare ?? compareAgents;
    this.indexOf = options.indexBy ?? null;
    this.all = new View<T>(this.compare, this.collapsedFn, this.pinRank, this.emptyPinRank);
  }

  private readonly collapsedFn = (key: string) => this.collapsed.has(key);

  /** The host-scoped view the search runs over. */
  private get base() {
    return this.host === null ? this.all : this.hostView(this.host);
  }

  private get view() {
    return this.filtered ?? this.base;
  }

  private hostView(hostId: string) {
    let view = this.byHost.get(hostId);
    if (!view) this.byHost.set(hostId, (view = new View<T>(this.compare, this.collapsedFn, this.pinRank, this.emptyPinRank)));
    return view;
  }

  /** Items in the current view (host and search applied). */
  get size() {
    return this.view.size;
  }

  get total() {
    return this.byKey.size;
  }

  /** All items, regardless of the host/search scope of the sidebar. Read with `version`. */
  items(): IterableIterator<T> {
    return this.byKey.values();
  }

  /** Items waiting for the user across all hosts (app badge). */
  get waiting() {
    return this.all.waiting;
  }

  get projectCount() {
    return this.view.groups.size;
  }

  get hostFilter() {
    return this.host;
  }

  /** Items on one host, regardless of search. */
  hostSize(hostId: string) {
    return this.byHost.get(hostId)?.size ?? 0;
  }

  get(key: string | null | undefined) {
    return key ? this.byKey.get(key) : undefined;
  }

  getEmptyProject(key: string | null | undefined) {
    return key ? this.emptyByKey.get(key) : undefined;
  }

  /** Members of one secondary-index bucket, most recent first (O(log n + count)). */
  indexed(bucket: string | null | undefined, count = 1): T[] {
    return bucket ? (this.buckets.get(bucket)?.range(0, count) ?? []) : [];
  }

  indexedSize(bucket: string | null | undefined) {
    return bucket ? (this.buckets.get(bucket)?.size ?? 0) : 0;
  }

  /** Flat order. */
  range(start: number, count: number) {
    return this.view.flat.range(start, count);
  }

  /** Lane size across all hosts and regardless of search (tab icon state). */
  allLaneSize(lane: Lane) {
    return this.all.lanes.get(lane)!.size;
  }

  laneSize(lane: Lane) {
    return this.view.lanes.get(lane)!.size;
  }

  laneRange(lane: Lane, start: number, count: number) {
    return this.view.lanes.get(lane)!.range(start, count);
  }

  statusHeight() {
    let height = 0;
    for (const index of this.view.statuses().values())
      if (index.size) height += GROUP_PITCH + index.size * AGENT_PITCH;
    return height;
  }

  statusRows(top: number, height: number) {
    const rows: (SidebarRow<T> | { kind: "status"; key: string; top: number; state: AgentState; count: number })[] = [];
    let y = 0;
    const end = top + height;
    for (const [state, index] of this.view.statuses()) {
      if (!index.size) continue;
      if (y >= end) break;
      if (y + GROUP_PITCH > top) rows.push({ kind: "status", key: "status/" + state, top: y, state, count: index.size });
      y += GROUP_PITCH;
      const first = Math.max(0, Math.floor((top - y) / AGENT_PITCH));
      const last = Math.min(index.size, Math.ceil((end - y) / AGENT_PITCH));
      if (last > first) index.range(first, last - first).forEach((item, i) =>
        rows.push({ kind: "item", key: item.key, top: y + (first + i) * AGENT_PITCH, item }));
      y += index.size * AGENT_PITCH;
    }
    return rows;
  }

  /** Height of the grouped list in pixels. */
  get groupedHeight() {
    return this.view.index.total;
  }

  groupedRows(top: number, height: number) {
    return this.view.rows(top, height);
  }

  private keepFolds = false;
  isCollapsed(key: string) {
    return (!this.filtered || this.keepFolds) && this.collapsed.has(key);
  }

  toggleGroup(key: string) {
    if (this.filtered && !this.keepFolds) return;
    if (this.collapsed.has(key)) this.collapsed.delete(key);
    else this.collapsed.add(key);
    this.all.refresh(key);
    this.filtered?.refresh(key);
    for (const view of this.byHost.values()) view.refresh(key);
    this.persist([...this.collapsed]);
    this.version.value++;
  }

  /** Scopes the list to one host (null for all). O(1) unless a search is active. */
  setHost(hostId: string | null) {
    if (hostId === this.host) return;
    this.host = hostId;
    if (this.predicate) this.rebuildFiltered();
    this.version.value++;
  }

  /** Builds the search view once (O(n log n)); later changes update it in O(log n). */
  setFilter(predicate: ((item: T) => boolean) | null, emptyPredicate?: ((project: EmptyProjectSummary) => boolean) | null, keepFolds = false) {
    this.keepFolds = keepFolds;
    this.predicate = predicate;
    this.emptyPredicate = emptyPredicate ?? null;
    if (!predicate) this.filtered = null;
    else this.rebuildFiltered();
    this.version.value++;
  }

  applyCollection(message: CollectionMessage<T>): void {
    if (message.type === "snapshot") {
      this.byKey.clear();
      this.all.clear();
      for (const view of this.byHost.values()) view.clear();
      this.filtered?.clear();
      this.buckets.clear();
      for (const item of message.items) this.put(item);
      for (const project of this.emptyByKey.values()) this.putEmptyProject(project);
    } else {
      if (message.generation !== this.generation) return;
      for (const change of message.changes) {
        const previous = this.byKey.get(change.key);
        if (previous) {
          this.all.remove(previous);
          this.byHost.get(previous.hostId)?.remove(previous);
          this.filtered?.remove(previous);
          this.unbucket(previous);
        }
        if (change.value) this.put(change.value);
        else this.byKey.delete(change.key);
      }
    }
    this.generation = message.generation;
    this.seq = message.seq;
    this.version.value++;
  }

  applyEmptyProjects(message: CollectionMessage<EmptyProjectSummary>): void {
    if (message.type === "snapshot") {
      for (const previous of this.emptyByKey.values()) {
        this.all.removeEmptyProject(previous);
        this.byHost.get(previous.hostId)?.removeEmptyProject(previous);
        this.filtered?.removeEmptyProject(previous);
      }
      this.emptyByKey.clear();
      for (const project of message.items) this.putEmptyProject(project);
    } else {
      if (message.generation !== this.emptyGeneration) return;
      for (const change of message.changes) {
        const previous = this.emptyByKey.get(change.key);
        if (previous) {
          this.all.removeEmptyProject(previous);
          this.byHost.get(previous.hostId)?.removeEmptyProject(previous);
          this.filtered?.removeEmptyProject(previous);
        }
        if (change.value) this.putEmptyProject(change.value);
        else this.emptyByKey.delete(change.key);
      }
    }
    this.emptyGeneration = message.generation;
    this.emptySeq = message.seq;
    this.version.value++;
  }

  /** The agent directory's wire messages (kept for the agent store and its tests). */
  apply(message: { type: string; generation?: string; seq?: number; agents?: T[]; changes?: Change<T>[] }) {
    if (message.type === "snapshot")
      this.applyCollection({ type: "snapshot", generation: message.generation!, seq: message.seq!, items: message.agents! });
    else if (message.type === "changes")
      this.applyCollection({ type: "changes", generation: message.generation!, seq: message.seq!, changes: message.changes! });
  }

  private matches(item: T) {
    return (this.host === null || item.hostId === this.host) && this.predicate!(item);
  }

  private matchesEmpty(project: EmptyProjectSummary) {
    return (this.host === null || project.hostId === this.host) && !!this.emptyPredicate?.(project);
  }

  private putEmptyProject(project: EmptyProjectSummary) {
    this.emptyByKey.set(project.key, project);
    this.all.addEmptyProject(project);
    this.hostView(project.hostId).addEmptyProject(project);
    if (this.filtered && this.matchesEmpty(project)) this.filtered.addEmptyProject(project);
  }

  private rebuildFiltered() {
    // Search results are always expanded so matches are never hidden in a collapsed group.
    const filtered = new View<T>(this.compare, key => this.keepFolds && this.collapsed.has(key), this.pinRank, this.emptyPinRank);
    const base = this.base;
    for (const item of base.flat.range(0, base.size)) if (this.predicate!(item)) filtered.add(item);
    if (this.emptyPredicate) {
      for (const project of this.emptyByKey.values())
        if (this.matchesEmpty(project)) filtered.addEmptyProject(project);
    }
    this.filtered = filtered;
  }

  private bucketsOf(item: T): (string | null)[] {
    const buckets = this.indexOf ? this.indexOf(item) : null;
    return Array.isArray(buckets) ? buckets : [buckets];
  }

  private unbucket(item: T) {
    for (const bucket of this.bucketsOf(item)) {
      if (!bucket) continue;
      const index = this.buckets.get(bucket);
      if (!index) continue;
      index.remove(item);
      if (!index.size) this.buckets.delete(bucket);
    }
  }

  private put(item: T) {
    this.byKey.set(item.key, item);
    this.all.add(item);
    this.hostView(item.hostId).add(item);
    if (this.filtered && this.matches(item)) this.filtered.add(item);
    for (const bucket of this.bucketsOf(item)) {
      if (!bucket) continue;
      let index = this.buckets.get(bucket);
      if (!index) this.buckets.set(bucket, (index = new OrderedIndex<T>(compareAgents)));
      index.insert(item);
    }
  }
}
