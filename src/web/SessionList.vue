<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import type { WorkspaceSummary } from "../shared/wire.ts";
import {
  AGENT_PITCH,
  GROUP_PITCH,
  groupState,
  type DirectoryStore,
  type ProjectGroup,
  type SidebarRow,
} from "./directory-store.ts";
import Icon from "./Icon.vue";
import ResultPreview from "./ResultPreview.vue";
import ProjectIcon from "./ProjectIcon.vue";
import { tildeHome } from "./format.ts";
import { resolveMarkerColor } from "./thread-markers.ts";
import { relativeAge } from "./timeline-display.ts";

// The sidebar: projects, then their threads (Paseo workspaces), windowed.
const props = defineProps<{
  store: DirectoryStore<WorkspaceSummary>;
  mode: "projects" | "recent" | "status";
  previewAgent: (workspace: string) => import("../shared/wire.ts").AgentSummary | undefined;
  hostLabels: Map<string, string>;
  hostStates: Map<string, string>;
  labelColors?: Record<string, Map<string, string>>;
  selectedKey: string | null;
  searching: boolean;
  queues?: Record<string, { count: number; paused: boolean }>;
}>();
const emit = defineEmits<{
  select: [key: string];
  read: [thread: WorkspaceSummary];
  new: [group: ProjectGroup<WorkspaceSummary>];
  menu: [thread: WorkspaceSummary, x: number, y: number];
  projectMenu: [group: ProjectGroup<WorkspaceSummary>, x: number, y: number];
  archive: [thread: WorkspaceSummary];
  archiveMany: [threads: WorkspaceSummary[]];
}>();

const selecting = ref(false);
const selectedThreads = ref<Map<string, WorkspaceSummary>>(new Map());
const selectedKeys = computed(() => selectedThreads.value);
let anchorKey: string | null = null;

function visibleItems(): WorkspaceSummary[] {
  props.store.version.value;
  if (props.mode === "status")
    return props.store.statusRows(0, props.store.statusHeight()).flatMap(row => row.kind === "item" ? [row.item] : []);
  if (props.mode === "projects") {
    return props.store
      .groupedRows(0, Math.max(props.store.groupedHeight, 1))
      .filter((r): r is Extract<SidebarRow<WorkspaceSummary>, { kind: "item" }> => r.kind === "item")
      .map((r) => r.item);
  }
  return props.store.range(0, props.store.size);
}

function enterSelect(thread: WorkspaceSummary) {
  selecting.value = true;
  selectedThreads.value = new Map([[thread.key, thread]]);
  anchorKey = thread.key;
}
function cancelSelect() {
  selecting.value = false;
  selectedThreads.value = new Map();
  anchorKey = null;
}
function toggleSelect(thread: WorkspaceSummary, shiftKey: boolean) {
  const next = new Map(selectedThreads.value);
  if (shiftKey && anchorKey) {
    const items = visibleItems();
    const a = items.findIndex((i) => i.key === anchorKey);
    const b = items.findIndex((i) => i.key === thread.key);
    if (a !== -1 && b !== -1) {
      const [lo, hi] = a <= b ? [a, b] : [b, a];
      for (let i = lo; i <= hi; i++) next.set(items[i]!.key, items[i]!);
      selectedThreads.value = next;
      return;
    }
  }
  if (next.has(thread.key)) next.delete(thread.key);
  else next.set(thread.key, thread);
  anchorKey = thread.key;
  selectedThreads.value = next;
  if (!next.size) cancelSelect();
}
function selectAllVisible() {
  const items = visibleItems();
  selectedThreads.value = new Map(items.map((i) => [i.key, i]));
  anchorKey = items[0]?.key ?? null;
}
function archiveSelected() {
  const list = Array.from(selectedThreads.value.values());
  if (!list.length) return;
  cancelSelect();
  emit("archiveMany", list);
}
function onWindowKeydown(event: KeyboardEvent) {
  if (event.key === "Escape" && selecting.value) {
    event.preventDefault();
    cancelSelect();
  }
}
defineExpose({ enterSelect, cancelSelect });

const OVERSCAN_PX = 320;
const LONG_PRESS_MS = 500;
const element = ref<HTMLElement | null>(null);
const scrollTop = ref(0);
const height = ref(600);
let frame = 0;
let observer: ResizeObserver | undefined;

const hasRows = computed(() => {
  props.store.version.value;
  return props.mode === "projects" ? props.store.projectCount > 0 : props.store.size > 0;
});
const listHeight = computed(() => {
  props.store.version.value;
  if (props.mode === "status") return props.store.statusHeight();
  return props.mode === "projects" ? props.store.groupedHeight : props.store.size * AGENT_PITCH;
});
// Only the visible window is materialized: O(window · log n) per change or scroll frame.
const statusLabels = { needs_input: "Needs you", failed: "Failed", running: "Running", waiting: "Waiting", unread: "Unread", done: "Done" };
const rows = computed<ReturnType<typeof props.store.statusRows>>(() => {
  props.store.version.value;
  const top = Math.max(0, scrollTop.value - OVERSCAN_PX);
  const span = height.value + OVERSCAN_PX * 2;
  if (props.mode === "status") return props.store.statusRows(top, span);
  if (props.mode === "projects") return props.store.groupedRows(top, span);
  const first = Math.floor(top / AGENT_PITCH);
  return props.store
    .range(first, Math.ceil(span / AGENT_PITCH) + 1)
    .map((item, i) => ({ kind: "item" as const, key: item.key, top: (first + i) * AGENT_PITCH, item }));
});

/** Tooltip for a project row: how many threads are in each state. */
const summary = (g: ProjectGroup<WorkspaceSummary>) =>
  [
    g.attention && `${g.attention} need you`,
    g.failed && `${g.failed} failed`,
    g.waiting && `${g.waiting} waiting`,
    g.running && `${g.running} running`,
    g.unread && `${g.unread} finished, not viewed`,
  ]
    .filter(Boolean)
    .join(" · ");
/** A dot only when a thread has news: it works, waits for you, failed or finished unseen. */
const dot = (t: WorkspaceSummary) =>
  t.attention
    ? "is-attention"
    : t.state === "failed"
      ? "is-error"
      : t.state === "waiting" ? "is-waiting" : t.state === "running"
        ? "is-running"
        : t.unread || t.state === "unread"
          ? "is-unread"
          : "";

// Ages ("5m", "3h") refresh once a minute; only the visible window re-renders.
const now = ref(Date.now());
let ageTimer: ReturnType<typeof setInterval> | undefined;

/** Machine(s) a project lives on, named on its row instead of under every thread. */
const groupHosts = (g: ProjectGroup<WorkspaceSummary>) => {
  const ids = [...g.hosts.keys()];
  if (ids.length === 1) return props.hostLabels.get(ids[0]) ?? "Unknown host";
  return `${ids.length} hosts`;
};
const groupHostsTitle = (g: ProjectGroup<WorkspaceSummary>) =>
  [...g.hosts.keys()].map((id) => props.hostLabels.get(id) ?? "Unknown host").join(", ");

// Project icons come from the daemon (custom, or favicon/logo in the project root); a letter tile otherwise.
const groupIconSource = (g: ProjectGroup<WorkspaceSummary>) => {
  const item = g.items.at(0);
  if (item) return item;
  const empty = g.emptyProjects?.values().next().value;
  return empty
    ? { hostId: empty.hostId, rootPath: empty.rootPath, projectId: empty.projectId, projectIconRevision: empty.iconRevision }
    : null;
};

// Hover card with the details a single-line row leaves out (Paseo's thread tooltip).
const canHover = matchMedia("(hover: hover) and (pointer: fine)").matches;
const card = ref<{ thread: WorkspaceSummary; top: number; left: number } | null>(null);
let cardTimer: ReturnType<typeof setTimeout> | undefined;
function hoverStart(event: MouseEvent, thread: WorkspaceSummary) {
  if (!canHover || selecting.value) return;
  clearTimeout(cardTimer);
  card.value = null;
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
  cardTimer = setTimeout(() => {
    if (!rows.value.some((r) => r.kind === "item" && r.key === thread.key)) return;
    card.value = { thread, top: Math.max(8, Math.min(rect.top - 4, window.innerHeight - 300)), left: rect.right + 10 };
  }, 420);
}
function holdCard() { clearTimeout(cardTimer); }
function hoverEnd() {
  clearTimeout(cardTimer);
  cardTimer = setTimeout(() => (card.value = null), 180);
}
// A row removed under the pointer (archived, collapsed, windowed out) never sends mouseleave:
// the card must not stay open for a thread that is no longer shown.
watch(rows, (list) => {
  const key = card.value?.thread.key;
  if (key && !list.some((r) => r.kind === "item" && r.key === key)) {
    clearTimeout(cardTimer);
    card.value = null;
  }
});

// Touch: a long press opens the thread menu (a tap still opens the thread).
let pressTimer: ReturnType<typeof setTimeout> | undefined;
let pressed = false;
function pressStart(event: PointerEvent, thread: WorkspaceSummary) {
  if (event.pointerType === "mouse") return;
  pressed = false;
  clearTimeout(pressTimer);
  const { clientX, clientY } = event;
  pressTimer = setTimeout(() => {
    pressed = true;
    navigator.vibrate?.(10);
    emit("menu", thread, clientX, clientY);
  }, LONG_PRESS_MS);
}
function pressEnd() {
  clearTimeout(pressTimer);
}
function open(event: MouseEvent, thread: WorkspaceSummary) {
  clearTimeout(cardTimer);
  card.value = null;
  if (pressed) {
    pressed = false; // the long press already opened the menu
    return;
  }
  if (selecting.value) {
    toggleSelect(thread, event.shiftKey);
    return;
  }
  if (event.shiftKey) {
    event.preventDefault();
    selecting.value = true;
    const next = new Map<string, WorkspaceSummary>();
    if (props.selectedKey) {
      anchorKey = props.selectedKey;
      const items = visibleItems();
      const a = items.findIndex((i) => i.key === props.selectedKey);
      const b = items.findIndex((i) => i.key === thread.key);
      if (a !== -1 && b !== -1) {
        const [lo, hi] = a <= b ? [a, b] : [b, a];
        for (let i = lo; i <= hi; i++) next.set(items[i]!.key, items[i]!);
      } else {
        next.set(thread.key, thread);
      }
    } else {
      anchorKey = thread.key;
      next.set(thread.key, thread);
    }
    selectedThreads.value = next;
    return;
  }
  emit("select", thread.key);
}
function menuButton(event: MouseEvent, thread: WorkspaceSummary) {
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
  emit("menu", thread, rect.left, rect.bottom + 4);
}
function projectMenuButton(event: MouseEvent, group: ProjectGroup<WorkspaceSummary>) {
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
  emit("projectMenu", group, rect.right - 210, rect.bottom + 4);
}

function onScroll() {
  pressEnd();
  clearTimeout(cardTimer);
  card.value = null;
  if (frame) return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    if (element.value) scrollTop.value = element.value.scrollTop;
  });
}
function syncAgeTimer() {
  clearInterval(ageTimer);
  ageTimer = undefined;
  if (document.hidden) return;
  ageTimer = setInterval(() => (now.value = Date.now()), 60_000);
}
function onAgeVisibility() {
  if (!document.hidden) now.value = Date.now();
  syncAgeTimer();
}
onMounted(() => {
  const el = element.value!;
  height.value = el.clientHeight || height.value;
  observer = new ResizeObserver(() => (height.value = el.clientHeight || height.value));
  observer.observe(el);
  syncAgeTimer();
  document.addEventListener("visibilitychange", onAgeVisibility);
  window.addEventListener("keydown", onWindowKeydown);
});
onUnmounted(() => {
  observer?.disconnect();
  cancelAnimationFrame(frame);
  clearTimeout(pressTimer);
  clearTimeout(cardTimer);
  clearInterval(ageTimer);
  document.removeEventListener("visibilitychange", onAgeVisibility);
  window.removeEventListener("keydown", onWindowKeydown);
});
</script>
<template>
  <div ref="element" class="session-list" :style="{ '--row-h': AGENT_PITCH + 'px' }" @scroll.passive="onScroll">
    <div class="session-spacer" :style="{ height: listHeight + 'px' }">
      <template v-for="row in rows" :key="row.key">
        <div v-if="row.kind === 'status'" class="group-row" :style="{ transform: `translateY(${row.top}px)`, height: GROUP_PITCH + 'px' }">
          <span class="side-label">{{ statusLabels[row.state] }} · {{ row.count }}</span>
        </div>
        <div
          v-else-if="row.kind === 'group'"
          class="group-row"
          :class="{ collapsed: row.collapsed, 'is-empty': !row.group.items.size }"
          :style="{ transform: `translateY(${row.top}px)`, height: GROUP_PITCH - 4 + 'px' }"
        >
          <button
            class="group-toggle"
            :aria-expanded="row.group.items.size ? !row.collapsed : undefined"
            @click="row.group.items.size ? store.toggleGroup(row.group.key) : emit('new', row.group)"
            @contextmenu.prevent="emit('projectMenu', row.group, $event.clientX, $event.clientY)"
          >
            <!-- Paseo's lead slot: the project icon, swapped for the fold chevron on hover. -->
            <span class="group-lead">
              <ProjectIcon :name="row.group.name" :source="groupIconSource(row.group)" />
              <Icon v-if="row.group.items.size" name="chevron" :size="14" class="group-chevron" />
            </span>
            <span class="group-name"><span class="group-name-text">{{ row.group.name }}</span><Icon v-if="row.group.pinnedAt" name="pin" :size="11" class="project-pin" title="Pinned project" /></span>
            <span class="group-host" :title="groupHostsTitle(row.group)">{{ groupHosts(row.group) }}</span>
            <!-- Every state present shows, most urgent first, so a collapsed project still says
                 "something is running" even while another thread waits for you. -->
            <span v-if="groupState(row.group) !== 'done'" class="group-marks" :title="summary(row.group)">
              <span v-if="row.group.attention" class="group-flag is-attention">{{ row.group.attention }}</span>
              <span v-if="row.group.failed" class="status-dot is-error"></span>
              <span v-if="row.group.waiting" class="status-dot is-waiting"></span>
              <span v-if="row.group.running" class="status-dot is-running"></span>
              <span v-if="row.group.unread" class="status-dot is-unread"></span>
            </span>
            <span v-if="row.collapsed && row.group.items.size" class="group-count">{{ row.group.items.size }}</span>
          </button>
          <button
            class="group-add"
            :aria-label="'New session in ' + row.group.name + ' on ' + groupHosts(row.group)"
            :title="'New session in ' + row.group.name + ' on ' + groupHosts(row.group)"
            @click="emit('new', row.group)"
          >
            <Icon name="plus" :size="14" />
          </button>
          <button
            class="group-add group-more"
            :aria-label="'Actions for project ' + row.group.name"
            title="Project settings, remove project"
            @click="projectMenuButton($event, row.group)"
          >
            <Icon name="more-v" :size="15" />
          </button>
        </div>
        <div
          v-else
          class="session-row"
          :class="{ chosen: !selecting && selectedKey === row.item.key, 'is-selected': selecting && selectedKeys.has(row.item.key) }"
          :style="{ transform: `translateY(${row.top}px)` }"
        >
          <button
            class="session"
            :class="{
              unread: row.item.unread,
              chosen: !selecting && selectedKey === row.item.key,
              'is-selected': selecting && selectedKeys.has(row.item.key),
              offline: hostStates.get(row.item.hostId) !== 'connected',
              nested: mode === 'projects',
            }"
            @click="open($event, row.item)"
            @contextmenu.prevent="emit('menu', row.item, $event.clientX, $event.clientY)"
            @pointerdown="pressStart($event, row.item)"
            @pointerup="pressEnd"
            @pointercancel="pressEnd"
            @pointerleave="pressEnd"
            @mouseenter="hoverStart($event, row.item)"
            @mouseleave="hoverEnd"
          >
            <span v-if="selecting" class="session-check" :class="{ checked: selectedKeys.has(row.item.key) }" aria-hidden="true">
              <Icon v-if="selectedKeys.has(row.item.key)" name="check" :size="11" />
            </span>
            <span v-else class="session-dot"><span v-if="dot(row.item)" class="status-dot" :class="dot(row.item)"></span></span>
            <span class="session-title">
              <Icon v-if="row.item.pinnedAt" name="pin" :size="11" class="pin-mark" />{{ row.item.name }}
              <span v-if="row.item.labels?.[0]" class="ws-label-pill" :class="'lc-' + resolveMarkerColor(row.item.labels[0], labelColors?.[row.item.hostId])">{{ row.item.labels[0] }}</span>
              <small v-if="queues?.[row.item.key]" :title="queues[row.item.key].paused ? 'Queue paused' : 'Queued messages'"> · {{ queues[row.item.key].paused ? 'Paused' : 'Queued' }} {{ queues[row.item.key].count }}</small>
            </span>
            <span v-if="mode !== 'projects'" class="session-project">{{ row.item.project }}</span>
            <span v-if="row.item.attention" class="pill pill-attention">Needs you</span>
            <span v-else-if="row.item.state === 'waiting'" class="session-age">Waiting</span>
            <span v-else class="session-age">{{ relativeAge(row.item.activityAt, now) }}</span>
          </button>
          <button
            v-if="!selecting"
            class="row-quick-archive"
            :aria-label="'Archive ' + row.item.name"
            title="Archive workspace"
            @click.stop="emit('archive', row.item)"
          >
            <Icon name="archive" :size="14" />
          </button>
          <button
            v-if="!selecting"
            class="row-more"
            :aria-label="'Actions for ' + row.item.name"
            title="Rename, pin, mark unread, archive"
            @click.stop="menuButton($event, row.item)"
          >
            <Icon name="more" :size="16" />
          </button>
        </div>
      </template>
    </div>
    <Teleport to="body">
      <div v-if="card" class="thread-card" :style="{ top: card.top + 'px', left: card.left + 'px' }" role="group" aria-label="Session preview"
        @mouseenter="holdCard" @mouseleave="hoverEnd" @focusin="holdCard" @focusout="hoverEnd">
        <p class="thread-card-title">{{ card.thread.name }}</p>
        <p>
          <Icon name="server" :size="14" />{{ hostLabels.get(card.thread.hostId) ?? "Unknown host" }}
          <span v-if="hostStates.get(card.thread.hostId) !== 'connected'" class="thread-card-off">offline</span>
        </p>
        <ResultPreview v-if="hostStates.get(card.thread.hostId) === 'connected'" :agent="previewAgent(card.thread.key)" :thread="card.thread" />
        <p v-if="card.thread.branch"><Icon name="branch" :size="14" />{{ card.thread.branch }}</p>
        <p><Icon name="folder" :size="14" />{{ tildeHome(card.thread.directory || card.thread.rootPath) }}</p>
        <p>
          <button class="btn btn-outline btn-sm" @click="emit('select', card.thread.key); card = null">Open</button>
          <button v-if="card.thread.unread" class="btn btn-ghost btn-sm" @click="emit('read', card.thread); card = null">Mark read</button>
        </p>
      </div>
    </Teleport>
    <div v-if="selecting" class="select-bar" role="region" aria-label="Batch workspace actions">
      <span class="select-bar-count">{{ selectedKeys.size }} selected</span>
      <button type="button" class="link-btn" @click="selectAllVisible">All</button>
      <button type="button" class="btn btn-sm btn-danger" :disabled="!selectedKeys.size" @click="archiveSelected">Archive</button>
      <button type="button" class="icon-btn" aria-label="Cancel selection" title="Cancel (Esc)" @click="cancelSelect"><Icon name="close" :size="14" /></button>
    </div>
    <div v-if="!hasRows" class="list-empty">
      {{ searching ? "No threads match." : "No threads yet. Add a host to get started." }}
    </div>
  </div>
</template>
