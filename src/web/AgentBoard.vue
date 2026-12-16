<script setup lang="ts">
import { AUTO_TITLE } from "./auto-title.ts";
import { inject, computed, nextTick, onMounted, onUnmounted, reactive, ref, shallowRef, watch } from "vue";
import { laneOf, type AgentSummary, type Permission, type TimelinePage, type WorkspaceSummary } from "../shared/wire.ts";
import AgentBoardMenu from "./AgentBoardMenu.vue";
import { useBoardArchive } from "./use-board-archive.ts";
import type { FileLink } from "./timeline-display.ts";
import AgentBoardCard from "./AgentBoardCard.vue";
import AgentBoardDetail from "./AgentBoardDetail.vue";
import {
  densities, widths, preset, type BoardLane as Lane, type BoardCard, archivedAgent, navigable, BOARD_SORTS, DONE_WINDOWS, boardCard, boardOptions, conversationSnippet, defaultBoardFilters, deriveBoard, groupSubagents,
  type BoardSort, type ConversationSnippet, type PermissionResponse,
} from "./agent-board.ts";
import type { DirectoryStore } from "./directory-store.ts";
import { safeGetItem, safeSetItem } from "./safe-storage.ts";
import { agentPath } from "./use-api.ts";
import { dialogOpen, focusables } from "./use-dialog.ts";

const autoTitle = inject(AUTO_TITLE, computed(() => null));
const props = defineProps<{
  archiveHosts: string[];
  store: DirectoryStore<AgentSummary>;
  workspaceStore: DirectoryStore<WorkspaceSummary>;
  hostLabels: Map<string, string>;
  hostByServer?: Map<string, string>;
  hostFilter: string | null;
  query: string;
  busy: boolean;
  respondPermission: (agent: AgentSummary, permission: Permission, response: PermissionResponse) => Promise<void>;
}>();
const emit = defineEmits<{ rename: [agent: AgentSummary]; reopen: [agent: AgentSummary]; file: [file: Exclude<FileLink, { kind: "copy" }>]; open: [key: string]; stop: [agent: AgentSummary]; read: [agent: AgentSummary]; archive: [agent: AgentSummary] }>();

const { showArchived, archived, fetching, archiveError, cursors, loadMore } = useBoardArchive(() => props.archiveHosts);
const collapseKey = "litepaseo-board-collapsed";
const collapsed = reactive(new Set(safeGetItem(collapseKey)?.split(",").filter(Boolean)));
function toggle(ids: Lane[]) {
  const expand = ids.every(id => collapsed.has(id));
  for (const id of ids) {
    if (expand) collapsed.delete(id);
    else collapsed.add(id);
  }
  safeSetItem(collapseKey, [...collapsed].join(","));
}
const PAGE = 40;
const TITLES: Record<Lane, string> = { needs_input: "Needs you", running: "Running", review: "To review", done: "Done", archived: "Archived" };
const HINTS: Record<Lane, string> = {
  needs_input: "Waiting on a permission or an answer", running: "Working or waiting on background tasks",
  review: "Finished or failed, not looked at yet", done: "Seen and settled", archived: "Archived sessions",
};
const SORT_LABELS: Record<BoardSort, string> = { recent: "Recent", oldest: "Oldest", project: "Project", title: "Title", context: "Context" };
const SORT_KEY = "litepaseo-agent-board-sort", WINDOW_KEY = "litepaseo-agent-board-done-window", NEST_KEY = "litepaseo-agent-board-nest";
const savedWindow = safeGetItem(WINDOW_KEY), savedSort = safeGetItem(SORT_KEY);
const filters = reactive({
  ...defaultBoardFilters(), query: props.query, hostId: props.hostFilter ?? "",
  doneWindow: DONE_WINDOWS.find((value) => value === savedWindow) ?? "all",
});
const sort = ref<BoardSort>(BOARD_SORTS.find((value) => value === savedSort) ?? "recent");
function preference(key: string, options: string[]) {
  const value = ref(preset(options, safeGetItem(key)));
  watch(value, next => safeSetItem(key, next));
  return value;
}
const density = preference("litepaseo-board-density", densities);
const laneWidth = preference("litepaseo-board-width", widths);
const hideSettled = ref(safeGetItem(NEST_KEY) === "true");
watch(() => props.hostFilter, (host) => { filters.hostId = host ?? ""; });
watch(() => props.query, (query) => { filters.query = query; });
watch(() => filters.doneWindow, (value) => safeSetItem(WINDOW_KEY, value));
watch(sort, (value) => safeSetItem(SORT_KEY, value));
watch(hideSettled, (value) => safeSetItem(NEST_KEY, String(value)));
const clearFilters = () => Object.assign(filters, defaultBoardFilters());

const limits = reactive<Record<Lane, number>>({ needs_input: PAGE, running: PAGE, review: PAGE, done: PAGE, archived: PAGE });
watch([filters, sort, hideSettled], () => {
  for (const lane of Object.keys(limits) as Lane[]) limits[lane] = PAGE;
});
function cardFor(agent: AgentSummary) {
  const workspace = agent.workspaceId ? props.workspaceStore.get(`${agent.hostId}:${agent.workspaceId}`) : undefined;
  return boardCard(agent, workspace, props.hostLabels.get(agent.hostId) ?? agent.hostId);
}
const cards = computed(() => {
  props.store.version.value;
  props.workspaceStore.version.value;
  return Array.from(props.store.items(), cardFor);
});
const allCards = computed(() => {
  if (!archived.value.length) return cards.value;
  const result = cards.value.slice();
  for (const item of archived.value) {
    const agent = archivedAgent(item);
    if (!props.store.get(agent.key)) result.push({ ...cardFor(agent), archived: item });
  }
  return result;
});
const options = computed(() => boardOptions(allCards.value));
const relations = computed(() => groupSubagents(cards.value, props.hostByServer));
const pageVisible = ref(!document.hidden);
const board = computed(() => {
  // Re-evaluate time windows on directory/filter changes and on resuming the tab, not on a timer.
  pageVisible.value;
  return deriveBoard(allCards.value, filters, sort.value, hideSettled.value, Date.now(), relations.value.parents, showArchived.value);
});
const laneMedia = matchMedia("(max-width: 760px)"), sheetMedia = matchMedia("(width < 1024px)");
const mobile = ref(laneMedia.matches), sheet = ref(sheetMedia.matches);
const activeLane = ref<Lane>("needs_input");
const cursorKey = ref<string | null>(null);
const detailKey = ref<string | null>(null);
const boardRoot = ref<HTMLElement | null>(null), search = ref<HTMLInputElement | null>(null), detailRoot = ref<HTMLElement | null>(null);
let laneChosen = false;
watch(board, ({ lanes }) => {
  if (activeLane.value === "archived" && showArchived.value) return;
  if (!laneChosen || !lanes.find(({ lane }) => lane === activeLane.value)?.cards.length)
    activeLane.value = lanes.find(({ cards }) => cards.length)?.lane ?? "needs_input";
}, { immediate: true });
function chooseLane(lane: Lane) {
  laneChosen = true;
  activeLane.value = lane;
  cursorKey.value = null;
}
const renderedLanes = computed(() => board.value.lanes.filter(({ lane }) => !mobile.value || lane === activeLane.value));
const selected = computed(() => {
  if (!detailKey.value) return null;
  props.store.version.value;
  props.workspaceStore.version.value;
  const agent = props.store.get(detailKey.value);
  return agent ? cardFor(agent) : null;
});
const siblings = computed(() => board.value.lanes.find(l => l.cards.some(c => c.agent.key === detailKey.value))?.cards ?? []);
const position = computed(() => siblings.value.findIndex(c => c.agent.key === detailKey.value));
const isModal = computed(() => sheet.value && !!selected.value);

// Only a selected card requests a preview. Cache successful snapshots until the drawer closes.
const previews = new Map<string, ConversationSnippet>();
const preview = shallowRef<ConversationSnippet | null>(null), previewError = ref("");
const loading = ref(false);
let request: AbortController;
watch(detailKey, (key, _previous, onCleanup) => {
  loading.value = false;
  preview.value = key ? previews.get(key) ?? null : null;
  previewError.value = "";
  if (!key) return;
  const controller = new AbortController();
  request = controller;
  onCleanup(() => controller.abort());
  if (!preview.value) void loadPreview();
}, { flush: "sync" });
async function loadPreview() {
  const key = detailKey.value;
  const agent = key && props.store.get(key);
  if (!key || !agent || loading.value) return;
  let current = preview.value;
  const controller = request;
  loading.value = true;
  previewError.value = "";
  const fetchPage = async (endpoint: string): Promise<TimelinePage> => {
    const result = await fetch(`/api${agentPath(agent)}/timeline${endpoint}`, {
      headers: { "x-litepaseo": "1" }, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)]),
    });
    if (!result.ok) throw new Error(`HTTP ${result.status}`);
    return result.json();
  };
  try {
    let snapshot = await fetchPage(current ? "?cursor=" + encodeURIComponent(JSON.stringify(current.cursor)) : "/latest");
    if (controller.signal.aborted) return;
    if (current && snapshot.epoch !== current.epoch) {
      previews.delete(key);
      current = preview.value = null;
      snapshot = await fetchPage("/latest");
    }
    if (controller.signal.aborted) return;
    const snippet = conversationSnippet(snapshot, current ?? undefined);
    previews.set(key, snippet);
    preview.value = snippet;
  } catch {
    if (!controller.signal.aborted) previewError.value = "Could not load the conversation preview. Open the session to see its history.";
  } finally {
    if (!controller.signal.aborted) loading.value = false;
  }
}

let opener: HTMLElement | null = null;
function cardElement(key: string | null) {
  return key ? boardRoot.value?.querySelector<HTMLElement>(`[data-board-key="${CSS.escape(key)}"]`) : null;
}
function closeDetail(restoreFocus = true) {
  const wasModal = isModal.value;
  const hadFocus = !!detailRoot.value?.contains(document.activeElement);
  const key = detailKey.value;
  detailKey.value = null;
  previews.clear();
  const previous = opener;
  opener = null;
  if (restoreFocus && (wasModal || hadFocus)) void nextTick(() => {
    (cardElement(key) ?? (previous?.isConnected ? previous : search.value))?.focus({ preventScroll: true });
  });
}
watch(selected, (card) => { if (!card && detailKey.value) closeDetail(); });
watch(isModal, (open) => {
  if (open) void nextTick(() => { if (isModal.value) detailRoot.value?.focus({ preventScroll: true }); });
});
function selectDetail(key: string, fromKeyboard = false) {
  if (showArchived.value && !props.store.get(key)) {
    closeDetail(false);
    activeLane.value = "archived";
    cursorKey.value = key;
    const index = board.value.lanes.at(-1)?.cards.findIndex(c => c.agent.key === key) ?? -1;
    limits.archived = Math.max(limits.archived, index + 1);
    void nextTick(() => cardElement(key)?.focus());
    return;
  }
  const agent = props.store.get(key);
  if (!agent) return;
  if (!detailKey.value) opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const lane = laneOf(agent.state);
  const index = board.value.lanes.find((column) => column.lane === lane)?.cards.findIndex((card) => card.agent.key === key) ?? -1;
  if (index >= 0) {
    laneChosen = true;
    activeLane.value = lane;
    limits[lane] = Math.max(limits[lane], Math.ceil((index + 1) / PAGE) * PAGE);
  }
  const changed = detailKey.value !== key;
  cursorKey.value = key;
  detailKey.value = key;
  void nextTick(() => {
    if (detailKey.value !== key) return;
    if (changed && detailRoot.value) detailRoot.value.scrollTop = 0;
    if (sheet.value) return;
    const el = fromKeyboard ? cardElement(key) : detailRoot.value;
    el?.focus({ preventScroll: true });
    if (fromKeyboard) el?.scrollIntoView({ block: "nearest", inline: "nearest" });
  });
}
function moveDetail(delta: number) {
  const index = position.value + delta;
  const next = siblings.value[index];
  if (!next) return;
  // Move focus before the pressed button becomes disabled.
  if (index === 0 || index === siblings.value.length - 1)
    detailRoot.value?.focus({ preventScroll: true });
  selectDetail(next.agent.key);
}
function openSession(key: string) {
  closeDetail(false);
  emit("open", key);
}

const feedback = ref("");
async function copy(text: string) {
  feedback.value = "";
  try {
    await navigator.clipboard.writeText(text);
    feedback.value = "Copied";
  } catch { feedback.value = "Copy failed"; }
}
const menu = shallowRef<{ trigger: HTMLElement; card: BoardCard; x: number; y: number } | null>(null);
function showMenu(card: BoardCard, event: MouseEvent) {
  const trigger = event.currentTarget as HTMLElement;
  if (event.type === "click" && menu.value?.card.agent.key === card.agent.key) {
    closeMenu();
    return;
  }
  trigger.focus({ preventScroll: true });
  const rect = trigger.getBoundingClientRect();
  const pointer = event.type === "contextmenu" && (event.clientX || event.clientY);
  menu.value = { card, trigger, x: pointer ? event.clientX : rect.left, y: pointer ? event.clientY : rect.bottom };
}
function closeMenu() {
  menu.value?.trigger.focus({ preventScroll: true });
  menu.value = null;
}
function actions({ agent: a, archived }: BoardCard) {
  const list: string[][] = [];
  if (archived) {
    if (archived.resumable) list.push(["a", "Reopen"]);
  } else {
    list.push(["open", "Open session"], ["r", "Rename"]);
    if (autoTitle.value) list.push(["t", "Auto title"]);
    if (a.unread) list.push(["u", "Mark read"]);
    if (a.state === "running") list.push(["s", "Stop"]);
    else if (a.state !== "needs_input") list.push(["a", "Archive"]);
  }
  list.push(["project", "Only this project"], ["provider", "Only this provider"]);
  if (props.hostLabels.size > 1) list.push(["hostId", "Only this host"]);
  return [...list, ["c", "Copy title"], ["i", "Copy session ID"]];
}
function run(card: BoardCard, id: string) {
  closeMenu();
  const a = card.agent;
  if (id === "project" || id === "provider" || id === "hostId") {
    const value = id === "project" ? card.project : a[id];
    filters[id] = filters[id] === value ? "" : value;
  } else if (id === "c" || id === "i") void copy(id === "i" ? a.id : a.title || "Untitled session");
  else if (id === "open") openSession(a.key);
  else if (!props.busy) {
    if (id === "t") autoTitle.value?.(a);
    if (id === "r") emit("rename", a);
    if (id === "s") emit("stop", a);
    if (id === "u") emit("read", a);
    if (id === "a") {
      if (card.archived) emit("reopen", a);
      else emit("archive", a);
    }
  }
}

function onKey(event: KeyboardEvent) {
  if (menu.value) {
    event.stopPropagation();
    return;
  }
  if (event.defaultPrevented || event.isComposing || dialogOpen() || event.metaKey || event.ctrlKey || event.altKey) return;
  const target = event.target instanceof HTMLElement ? event.target : null;
  const key = event.key.toLowerCase();
  if (key === "escape" && (detailKey.value || board.value.hasActiveFilters)) {
    event.preventDefault();
    if (detailKey.value) closeDetail();
    else clearFilters();
    return;
  }
  if (key === "tab" && isModal.value && detailRoot.value) {
    const root = detailRoot.value;
    const items = focusables(root), first = items[0], last = items.at(-1);
    if (!root.contains(target) || target === root || (event.shiftKey ? target === first : target === last)) {
      event.preventDefault();
      (event.shiftKey ? last ?? root : first ?? root).focus();
    }
    return;
  }
  if (isModal.value) event.stopPropagation(); // Don't run unrelated app shortcuts behind the sheet.
  if (target?.isContentEditable || target?.closest("input, select, textarea")) return;
  if (key === "/") {
    event.preventDefault();
    if (isModal.value) closeDetail(false);
    void nextTick(() => search.value?.focus());
    return;
  }
  const focused = target?.closest<HTMLElement>("[data-board-key]")?.dataset.boardKey;
  const current = focused ?? cursorKey.value;
  const popup = target?.closest('[role="menu"], dialog, [role="dialog"]');
  if (!event.shiftKey && (!popup || popup === detailRoot.value)) {
    if (key === "e" && !mobile.value && !isModal.value) {
      event.preventDefault();
      toggle(board.value.lanes.filter(l => !l.cards.length).map(l => l.lane));
      return;
    }
    if (key === "]" && detailKey.value) { event.preventDefault(); closeDetail(); return; }
    if (current && ["a", "u", "r", "t", "s", "c", "i", "]"].includes(key)) {
      const card = selected.value?.agent.key === current ? selected.value : board.value.lanes
        .filter(l => mobile.value ? l.lane === activeLane.value : !collapsed.has(l.lane))
        .map(l => l.cards.find(c => c.agent.key === current)).find(Boolean);
      if (!card) return;
      event.preventDefault();
      if (key === "]") selectDetail(current);
      else if (actions(card).some(([id]) => id === key)) run(card, key);
      return;
    }
  }
  if (key === "enter" && detailKey.value && !focused && !target?.closest("button, a[href], summary")) {
    event.preventDefault();
    openSession(detailKey.value);
    return;
  }
  const nonEmpty = navigable(board.value.lanes, mobile.value ? undefined : collapsed);
  const currentLane = !mobile.value && current ? nonEmpty.find(({ cards }) => cards.some(({ agent }) => agent.key === current))?.lane : null;
  const column = nonEmpty.find(({ lane }) => lane === (currentLane ?? activeLane.value)) ?? nonEmpty[0];
  if (!column) return;
  const index = column.cards.findIndex(({ agent }) => agent.key === current);
  if (key === "enter") {
    if (target?.closest("button, a[href], summary")) return;
    event.preventDefault();
    const card = column.cards[Math.max(0, index)];
    if (card.archived?.resumable) run(card, "a");
    else if (!card.archived) openSession(card.agent.key);
  } else if (["j", "k", "arrowdown", "arrowup"].includes(key)) {
    event.preventDefault();
    const delta = key === "j" || key === "arrowdown" ? 1 : -1;
    const next = index < 0 ? 0 : Math.min(Math.max(0, index + delta), column.cards.length - 1);
    selectDetail(column.cards[next].agent.key, true);
  } else if (["h", "l", "arrowleft", "arrowright"].includes(key)) {
    event.preventDefault();
    const delta = key === "l" || key === "arrowright" ? 1 : -1;
    const next = nonEmpty[nonEmpty.indexOf(column) + delta];
    if (next) selectDetail(next.cards[Math.min(Math.max(0, index), next.cards.length - 1)].agent.key, true);
  }
}

// IntersectionObserver does no work between layout changes. The only interval is the shared
// elapsed clock, gated by the viewport, current lane, modal and document visibility.
const clock = { now: shallowRef(Date.now()) };
const timedKeys = computed(() => renderedLanes.value.find(({ lane }) => lane === "running" && (mobile.value || !collapsed.has(lane)))?.cards.slice(0, limits.running)
  .filter(({ agent }) => agent.turnStartedAt).map(({ agent }) => agent.key) ?? []);
const visibleTimed = shallowRef(new Set<string>());
const observed = new Set<HTMLElement>(), intersecting = new Set<HTMLElement>();
let observer: IntersectionObserver | undefined, timer: ReturnType<typeof setInterval> | undefined;
function updateIntersections() {
  visibleTimed.value = new Set(Array.from(intersecting, (el) => el.dataset.boardKey!));
}
function observeCards() {
  const elements = new Set(Array.from(boardRoot.value?.querySelectorAll<HTMLElement>("[data-board-timed]") ?? []));
  for (const el of observed) if (!elements.has(el)) {
    observer?.unobserve(el);
    observed.delete(el);
    intersecting.delete(el);
  }
  for (const el of elements) if (!observed.has(el)) {
    observed.add(el);
    if (observer) observer.observe(el);
    else intersecting.add(el);
  }
  updateIntersections();
}
function stopClock() {
  clearInterval(timer);
  timer = undefined;
}
watch(() => pageVisible.value && !isModal.value && timedKeys.value.some((key) => visibleTimed.value.has(key)), (running) => {
  stopClock();
  if (running) {
    clock.now.value = Date.now();
    timer = setInterval(() => { clock.now.value = Date.now(); }, 1000);
  }
}, { flush: "sync" });
watch(() => JSON.stringify(timedKeys.value), observeCards, { flush: "post" });
function onVisibility() { pageVisible.value = !document.hidden; }
function onMedia() { mobile.value = laneMedia.matches; sheet.value = sheetMedia.matches; }
onMounted(() => {
  if (typeof IntersectionObserver === "function") observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      const el = entry.target as HTMLElement;
      if (entry.isIntersecting && observed.has(el)) intersecting.add(el);
      else intersecting.delete(el);
    }
    updateIntersections();
  });
  observeCards();
  document.addEventListener("keydown", onKey);
  document.addEventListener("visibilitychange", onVisibility);
  laneMedia.addEventListener("change", onMedia);
  sheetMedia.addEventListener("change", onMedia);
});
onUnmounted(() => {
  stopClock();
  observer?.disconnect();
  document.removeEventListener("keydown", onKey);
  document.removeEventListener("visibilitychange", onVisibility);
  laneMedia.removeEventListener("change", onMedia);
  sheetMedia.removeEventListener("change", onMedia);
});
</script>

<template>
  <div ref="boardRoot" class="board-view">
    <Teleport to="body">
      <span class="board-feedback" role="status" @animationend="feedback = ''">{{ feedback }}</span>
      <AgentBoardMenu v-if="menu" :key="menu.card.agent.key + ':' + menu.x + ':' + menu.y"
        :at="menu" :actions="actions(menu.card)" @close="closeMenu" @pick="run(menu.card, $event)" />
    </Teleport>
    <div class="board-toolbar" role="group" aria-label="Agent board filters" :inert="isModal">
      <label>Density<select v-model="density" aria-label="Density"><option v-for="d in densities" :key="d">{{ d }}</option></select></label>
      <label v-if="!mobile">Lane width<select v-model="laneWidth" aria-label="Lane width"><option v-for="w in widths" :key="w">{{ w }}</option></select></label>
      <input ref="search" v-model="filters.query" class="board-search" type="search" aria-label="Search agents" placeholder="Search agents…" aria-keyshortcuts="/" />
      <label v-if="hostLabels.size > 1">Host
        <select v-model="filters.hostId" aria-label="Host">
          <option value="">All</option><option v-for="[id, label] in hostLabels" :key="id" :value="id">{{ label }}</option>
        </select>
      </label>
      <label>Project
        <select v-model="filters.project" aria-label="Project">
          <option value="">All</option><option v-for="project in options.projects" :key="project">{{ project }}</option>
        </select>
      </label>
      <label v-if="options.labels.length || filters.label">Label
        <select v-model="filters.label" aria-label="Label">
          <option value="">All</option><option v-for="label in options.labels" :key="label">{{ label }}</option>
        </select>
      </label>
      <label>Provider
        <select v-model="filters.provider" aria-label="Provider">
          <option value="">All</option><option v-for="provider in options.providers" :key="provider">{{ provider }}</option>
        </select>
      </label>
      <label>Done
        <select v-model="filters.doneWindow" aria-label="Done window">
          <option v-for="window in DONE_WINDOWS" :key="window" :value="window">{{ window === 'all' ? 'All' : window }}</option>
        </select>
      </label>
      <label>Sort
        <select v-model="sort" aria-label="Sort">
          <option v-for="option in BOARD_SORTS" :key="option" :value="option">{{ SORT_LABELS[option] }}</option>
        </select>
      </label>
      <label class="board-nest"><input v-model="showArchived" type="checkbox" /> Show archived</label>
      <label v-if="relations.parents.size" class="board-nest"><input v-model="hideSettled" type="checkbox" /> Nest settled subagents</label>
    </div>
    <div v-if="board.hasActiveFilters" class="board-filter-summary" :inert="isModal">
      <span role="status">{{ board.hidden }} hidden by filters</span>
      <button class="btn btn-ghost btn-sm" @click="clearFilters">Clear filters</button>
    </div>
    <div v-if="mobile" class="board-lane-tabs" :class="{ five: showArchived }" role="tablist" aria-label="Agent lanes" :inert="isModal">
      <button v-for="{ lane, cards: laneCards } in board.lanes" :id="'board-tab-' + lane" :key="lane" type="button" role="tab"
        :aria-selected="activeLane === lane" :aria-controls="'board-lane-' + lane" @click="chooseLane(lane)">
        <span>{{ TITLES[lane] }}</span> <span>({{ laneCards.length }})</span>
      </button>
    </div>
    <div class="board-layout" :class="{ 'with-detail': selected && !sheet }">
      <div class="agent-board" :data-width="laneWidth" :class="{ flexible: !mobile && (laneWidth !== 'Default' || showArchived || board.lanes.some(l => collapsed.has(l.lane))) }" :inert="isModal">
        <section v-for="column in renderedLanes" :id="'board-lane-' + column.lane" :key="column.lane" class="lane" :class="['lane-' + column.lane, { folded: !mobile && collapsed.has(column.lane) }]"
          :role="mobile ? 'tabpanel' : undefined" :aria-labelledby="(mobile ? 'board-tab-' : 'board-heading-') + column.lane">
          <header class="lane-head" :title="HINTS[column.lane]">
            <span class="lane-dot"></span>
            <h3 :id="'board-heading-' + column.lane">{{ TITLES[column.lane] }}</h3>
            <span class="count">{{ column.cards.length }}</span>
            <span v-if="column.hidden" class="lane-hidden">{{ column.hidden }} hidden</span>
            <button v-if="!mobile" class="icon-btn" :aria-expanded="!collapsed.has(column.lane)"
              :aria-label="(collapsed.has(column.lane) ? 'Expand ' : 'Collapse ') + TITLES[column.lane]"
              @click="toggle([column.lane])">{{ collapsed.has(column.lane) ? '›' : '‹' }}</button>
          </header>
          <template v-if="mobile || !collapsed.has(column.lane)">
            <AgentBoardCard :query="filters.query" :density="density" v-for="card in column.cards.slice(0, limits[column.lane])" :key="card.agent.key" :card="card"
              :host-label="hostLabels.size > 1 ? card.hostLabel : undefined"
              :children="relations.children.get(card.agent.key)" :selected="cursorKey === card.agent.key" :busy="busy" :clock="clock.now"
              :menu-open="menu?.card.agent.key === card.agent.key" @menu="showMenu(card, $event)" @copy="copy" @reopen="emit('reopen', card.agent)"
              @select="selectDetail" @open="openSession(card.agent.key)" @stop="emit('stop', card.agent)" @read="emit('read', card.agent)" @archive="emit('archive', card.agent)"
              @respond="(permission, behavior) => respondPermission(card.agent, permission, { behavior })" />
            <button v-if="column.cards.length > limits[column.lane]" class="btn btn-ghost lane-more" @click="limits[column.lane] += PAGE">
              Show {{ Math.min(PAGE, column.cards.length - limits[column.lane]) }} more
            </button>
            <template v-if="column.lane === 'archived'">
              <p v-if="archiveError" role="alert">{{ archiveError }}</p>
              <p v-if="!archiveHosts.length">No connected hosts support archives.</p>
              <button v-else-if="cursors.size" class="btn btn-ghost" :disabled="fetching" @click="loadMore">{{ fetching ? 'Loading…' : 'Load more' }}</button>
            </template>
            <p v-if="!column.cards.length && (column.lane !== 'archived' || (!fetching && archiveHosts.length))" class="column-empty">{{ column.hidden ? 'No matching agents' : 'Nothing here' }}</p>
          </template>
        </section>
      </div>
      <Teleport to="body" :disabled="!sheet">
        <div v-if="selected" class="board-detail-wrap" :class="{ 'is-sheet': sheet }" @click.self="closeDetail()">
          <aside ref="detailRoot" class="board-detail" :role="sheet ? 'dialog' : undefined" :aria-modal="sheet ? 'true' : undefined" aria-labelledby="board-detail-title" tabindex="-1">
            <AgentBoardDetail :card="selected" :children="relations.children.get(selected.agent.key)" :busy="busy" :preview="preview" :preview-error="previewError"
              :position="position" :total="siblings.length" :loading="loading"
              @move="moveDetail" @copy="copy" @older="loadPreview"
              @file="emit('file', $event)" @rename="emit('rename', selected.agent)"
              @close="closeDetail()" @open="openSession(selected.agent.key)" @stop="emit('stop', selected.agent)" @read="emit('read', $event)" @archive="emit('archive', selected.agent)"
              @select="selectDetail" @respond="(permission, response) => selected && respondPermission(selected.agent, permission, response)" />
          </aside>
        </div>
      </Teleport>
    </div>
  </div>
</template>

<style>
.agent-board.flexible { display: flex; flex-wrap: wrap; }
.flexible > .lane { flex: 1 1 var(--lane-size, 190px); }
.agent-board[data-width="Compact"] { --lane-size: clamp(180px, 16vw, 240px); }
.flexible[data-width="Compact"] > .lane:not(.folded) { max-width: 250px; }
.agent-board[data-width="Wide"] { --lane-size: clamp(320px, 28vw, 440px); }
@media (prefers-reduced-motion: no-preference) {
  .flexible > .lane { transition: flex-basis .18s; }
}
.flexible > .folded { flex: 0 0 46px; padding: 4px; }
.folded .lane-head { writing-mode: vertical-rl; padding: 0; margin: auto; }
.folded button { writing-mode: horizontal-tb; order: -1; }
.board-feedback:not(:empty) {
  position: fixed; inset: auto 50% 2rem auto; translate: 50% 0; z-index: var(--z-menu);
  background: var(--fg); color: var(--surface-0); border-radius: 8px; padding: 6px 12px;
  animation: board-feedback 1.6s forwards; pointer-events: none;
}
@keyframes board-feedback { 85% { opacity: 1; } to { opacity: 0; } }
.board-detail button.board-pill { white-space: normal; overflow-wrap: anywhere; }
.board-lane-tabs.five { display: flex; overflow-x: auto; }
.board-lane-tabs.five button { flex: none; padding-inline: 10px; }
.board-detail-provider.board-pill { justify-self: start; text-align: left; }
.board-view button.board-pill, .board-detail button.board-pill { min-height: 24px; min-width: 24px; }
.board-detail-actions { align-items: center; }
.board-detail [role="tablist"] { margin-top: 12px; }
.board-snippet-head time { color: var(--fg-muted); font-size: 11px; }
.board-view button.board-pill:hover, .board-detail button.board-pill:hover { color: var(--accent); }
@media (pointer: coarse) {
  .board-view button.board-pill, .board-detail button.board-pill, .board-project button, .board-menu button, .board-detail [role="tab"] { min-height: 44px; min-width: 44px; }
}
</style>
