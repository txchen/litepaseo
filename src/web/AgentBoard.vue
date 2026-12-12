<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, reactive, ref, shallowRef, watch } from "vue";
import { laneOf, type AgentSummary, type Lane, type Permission, type TimelineSnapshot, type WorkspaceSummary } from "../shared/wire.ts";
import AgentBoardCard from "./AgentBoardCard.vue";
import AgentBoardDetail from "./AgentBoardDetail.vue";
import {
  BOARD_SORTS, DONE_WINDOWS, boardCard, boardOptions, conversationSnippet, defaultBoardFilters, deriveBoard, groupSubagents,
  type BoardSort, type ConversationSnippet, type PermissionResponse,
} from "./agent-board.ts";
import type { DirectoryStore } from "./directory-store.ts";
import { safeGetItem, safeSetItem } from "./safe-storage.ts";
import { agentPath } from "./use-api.ts";
import { dialogOpen, focusables } from "./use-dialog.ts";

const props = defineProps<{
  store: DirectoryStore<AgentSummary>;
  workspaceStore: DirectoryStore<WorkspaceSummary>;
  hostLabels: Map<string, string>;
  hostByServer?: Map<string, string>;
  hostFilter: string | null;
  query: string;
  busy: boolean;
  respondPermission: (agent: AgentSummary, permission: Permission, response: PermissionResponse) => Promise<void>;
}>();
const emit = defineEmits<{ open: [key: string]; stop: [agent: AgentSummary]; read: [agent: AgentSummary]; archive: [agent: AgentSummary] }>();

const PAGE = 40;
const TITLES: Record<Lane, string> = { needs_input: "Needs you", running: "Running", review: "To review", done: "Done" };
const HINTS: Record<Lane, string> = {
  needs_input: "Waiting on a permission or an answer", running: "Working or waiting on background tasks",
  review: "Finished or failed, not looked at yet", done: "Seen and settled",
};
const SORT_LABELS: Record<BoardSort, string> = { recent: "Recent", oldest: "Oldest", project: "Project", title: "Title", context: "Context" };
const SORT_KEY = "litepaseo-agent-board-sort", WINDOW_KEY = "litepaseo-agent-board-done-window", NEST_KEY = "litepaseo-agent-board-nest";
const savedWindow = safeGetItem(WINDOW_KEY), savedSort = safeGetItem(SORT_KEY);
const filters = reactive({
  ...defaultBoardFilters(), query: props.query, hostId: props.hostFilter ?? "",
  doneWindow: DONE_WINDOWS.find((value) => value === savedWindow) ?? "all",
});
const sort = ref<BoardSort>(BOARD_SORTS.find((value) => value === savedSort) ?? "recent");
const hideSettled = ref(safeGetItem(NEST_KEY) === "true");
watch(() => props.hostFilter, (host) => { filters.hostId = host ?? ""; });
watch(() => props.query, (query) => { filters.query = query; });
watch(() => filters.doneWindow, (value) => safeSetItem(WINDOW_KEY, value));
watch(sort, (value) => safeSetItem(SORT_KEY, value));
watch(hideSettled, (value) => safeSetItem(NEST_KEY, String(value)));
const clearFilters = () => Object.assign(filters, defaultBoardFilters());

const limits = reactive<Record<Lane, number>>({ needs_input: PAGE, running: PAGE, review: PAGE, done: PAGE });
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
const options = computed(() => boardOptions(cards.value));
const relations = computed(() => groupSubagents(cards.value, props.hostByServer));
const pageVisible = ref(!document.hidden);
const board = computed(() => {
  // Re-evaluate time windows on directory/filter changes and on resuming the tab, not on a timer.
  pageVisible.value;
  return deriveBoard(cards.value, filters, sort.value, hideSettled.value, Date.now(), relations.value.parents);
});
const laneMedia = matchMedia("(max-width: 760px)"), sheetMedia = matchMedia("(width < 1024px)");
const mobile = ref(laneMedia.matches), sheet = ref(sheetMedia.matches);
const activeLane = ref<Lane>("needs_input");
const cursorKey = ref<string | null>(null);
const detailKey = ref<string | null>(null);
const boardRoot = ref<HTMLElement | null>(null), search = ref<HTMLInputElement | null>(null), detailRoot = ref<HTMLElement | null>(null);
let laneChosen = false;
watch(board, ({ lanes }) => {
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
const isModal = computed(() => sheet.value && !!selected.value);

// Only a selected card requests a preview. Cache successful snapshots until the drawer closes.
const previews = new Map<string, ConversationSnippet>();
const preview = shallowRef<ConversationSnippet | null>(null), previewError = ref("");
watch(detailKey, async (key, _previous, onCleanup) => {
  preview.value = key ? previews.get(key) ?? null : null;
  previewError.value = "";
  if (!key || preview.value) return;
  const agent = props.store.get(key);
  if (!agent) return;
  const request = new AbortController();
  onCleanup(() => request.abort());
  try {
    const result = await fetch(`/api${agentPath(agent)}/timeline/latest`, {
      headers: { "x-litepaseo": "1" }, signal: AbortSignal.any([request.signal, AbortSignal.timeout(20_000)]),
    });
    if (!result.ok) throw new Error(`HTTP ${result.status}`);
    const snapshot: TimelineSnapshot = await result.json();
    if (request.signal.aborted) return;
    const snippet = conversationSnippet(snapshot);
    previews.set(key, snippet);
    preview.value = snippet;
  } catch {
    if (!request.signal.aborted) previewError.value = "Could not load the conversation preview. Open the session to see its history.";
  }
}, { flush: "sync" });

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
function openSession(key: string) {
  closeDetail(false);
  emit("open", key);
}

function onKey(event: KeyboardEvent) {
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
  const nonEmpty = board.value.lanes.filter(({ cards }) => cards.length);
  const currentLane = !mobile.value && current ? nonEmpty.find(({ cards }) => cards.some(({ agent }) => agent.key === current))?.lane : null;
  const column = nonEmpty.find(({ lane }) => lane === (currentLane ?? activeLane.value)) ?? nonEmpty[0];
  if (!column) return;
  const index = column.cards.findIndex(({ agent }) => agent.key === current);
  if (key === "enter") {
    if (target?.closest("button, a[href], summary")) return;
    event.preventDefault();
    openSession(focused ?? detailKey.value ?? column.cards[Math.max(0, index)].agent.key);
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
const timedKeys = computed(() => renderedLanes.value.find(({ lane }) => lane === "running")?.cards.slice(0, limits.running)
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
    <div class="board-toolbar" role="group" aria-label="Agent board filters" :inert="isModal">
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
      <label v-if="relations.parents.size" class="board-nest"><input v-model="hideSettled" type="checkbox" /> Nest settled subagents</label>
    </div>
    <div v-if="board.hasActiveFilters" class="board-filter-summary" :inert="isModal">
      <span role="status">{{ board.hidden }} hidden by filters</span>
      <button class="btn btn-ghost btn-sm" @click="clearFilters">Clear filters</button>
    </div>
    <div v-if="mobile" class="board-lane-tabs" role="tablist" aria-label="Agent lanes" :inert="isModal">
      <button v-for="{ lane, cards: laneCards } in board.lanes" :id="'board-tab-' + lane" :key="lane" type="button" role="tab"
        :aria-selected="activeLane === lane" :aria-controls="'board-lane-' + lane" @click="chooseLane(lane)">
        <span>{{ TITLES[lane] }}</span> <span>({{ laneCards.length }})</span>
      </button>
    </div>
    <div class="board-layout" :class="{ 'with-detail': selected && !sheet }">
      <div class="agent-board" :inert="isModal">
        <section v-for="column in renderedLanes" :id="'board-lane-' + column.lane" :key="column.lane" class="lane" :class="'lane-' + column.lane"
          :role="mobile ? 'tabpanel' : undefined" :aria-labelledby="(mobile ? 'board-tab-' : 'board-heading-') + column.lane">
          <header class="lane-head" :title="HINTS[column.lane]">
            <span class="lane-dot"></span>
            <h3 :id="'board-heading-' + column.lane">{{ TITLES[column.lane] }}</h3>
            <span class="count">{{ column.cards.length }}</span>
            <span v-if="column.hidden" class="lane-hidden">{{ column.hidden }} hidden</span>
          </header>
          <AgentBoardCard v-for="card in column.cards.slice(0, limits[column.lane])" :key="card.agent.key" :card="card"
            :host-label="hostLabels.size > 1 ? card.hostLabel : undefined"
            :children="relations.children.get(card.agent.key)" :selected="cursorKey === card.agent.key" :busy="busy" :clock="clock.now"
            @select="selectDetail" @open="openSession(card.agent.key)" @stop="emit('stop', card.agent)" @read="emit('read', card.agent)" @archive="emit('archive', card.agent)"
            @respond="(permission, behavior) => respondPermission(card.agent, permission, { behavior })" />
          <button v-if="column.cards.length > limits[column.lane]" class="btn btn-ghost lane-more" @click="limits[column.lane] += PAGE">
            Show {{ Math.min(PAGE, column.cards.length - limits[column.lane]) }} more
          </button>
          <p v-if="!column.cards.length" class="column-empty">{{ column.hidden ? 'No matching agents' : 'Nothing here' }}</p>
        </section>
      </div>
      <Teleport to="body" :disabled="!sheet">
        <div v-if="selected" class="board-detail-wrap" :class="{ 'is-sheet': sheet }" @click.self="closeDetail()">
          <aside ref="detailRoot" class="board-detail" :role="sheet ? 'dialog' : undefined" :aria-modal="sheet ? 'true' : undefined" aria-labelledby="board-detail-title" tabindex="-1">
            <AgentBoardDetail :card="selected" :children="relations.children.get(selected.agent.key)" :busy="busy" :preview="preview" :preview-error="previewError"
              @close="closeDetail()" @open="openSession(selected.agent.key)" @stop="emit('stop', selected.agent)" @read="emit('read', selected.agent)" @archive="emit('archive', selected.agent)"
              @select="selectDetail" @respond="(permission, response) => selected && respondPermission(selected.agent, permission, response)" />
          </aside>
        </div>
      </Teleport>
    </div>
  </div>
</template>
