<script setup lang="ts">
import { computed, ref } from "vue";
import type { BotSummary, HostState, WorkspaceSummary } from "../shared/wire.ts";
import type { DirectoryStore, ProjectGroup } from "./directory-store.ts";
import type { StreamState } from "./event-stream.ts";
import Icon from "./Icon.vue";
import SessionList from "./SessionList.vue";
import { resolveMarkerColor } from "./thread-markers.ts";
import { cycleTheme, theme } from "./theme.ts";
import UsagePanel, { type UsageReport } from "./UsagePanel.vue";

export type Mode = "projects" | "bot";
export type Tab = "bot" | "chat" | "board" | "hosts" | "settings" | "schedules";

/**
 * The sidebar, as in Paseo: search and the few pages, the workspace list with its grouping and
 * host filter, usage, and the footer (live state, schedules, hosts, theme, settings).
 * The default slot holds the resize handle.
 */
const props = defineProps<{
  hosts: HostState[];
  store: DirectoryStore<WorkspaceSummary>;
  previewAgent: (workspace: string) => import("../shared/wire.ts").AgentSummary | undefined;
  counts: Record<"needs_input" | "running" | "review", number>;
  hostLabels: Map<string, string>;
  hostStates: Map<string, string>;
  labelColors?: Record<string, Map<string, string>>;
  queues: Record<string, { count: number; paused: boolean }>;
  selectedThread: string | null;
  usage: UsageReport | null;
  usageLoading: boolean;
  directoryState: StreamState;
  mode: Mode;
  tab: Tab;
  botSummary?: BotSummary;
}>();
const query = defineModel<string>("query", { required: true });
const hideDone = defineModel<boolean>("hideDone", { required: true });
const listMode = defineModel<"projects" | "recent" | "status">("listMode", { required: true });
const hostFilter = defineModel<string | null>("hostFilter", { required: true });
const labelFilter = defineModel<string | null>("labelFilter", { default: null });
const emit = defineEmits<{
  select: [key: string];
  read: [thread: WorkspaceSummary];
  new: [group: ProjectGroup<WorkspaceSummary>];
  menu: [thread: WorkspaceSummary, x: number, y: number];
  projectMenu: [group: ProjectGroup<WorkspaceSummary>, x: number, y: number];
  switchMode: [mode: Mode];
  openTab: [tab: Tab];
  refreshUsage: [reportId?: string, hostIds?: string[]];
  openUsage: [];
  openCommandCenter: [];
  addProject: [];
  openArchived: [];
  openImportSession: [];
  archiveThread: [thread: WorkspaceSummary];
  archiveThreads: [threads: WorkspaceSummary[]];
}>();

const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
const viewMenu = ref(false);
const searchInput = ref<HTMLInputElement | null>(null);
const sessionListRef = ref<InstanceType<typeof SessionList> | null>(null);

const sessionCount = computed(() => {
  props.store.version.value;
  return props.store.total;
});
const viewSize = computed(() => {
  props.store.version.value;
  return props.store.size;
});
const projectCount = computed(() => {
  props.store.version.value;
  return props.store.projectCount;
});
const hostCounts = computed(() => {
  props.store.version.value;
  return new Map(props.hosts.map((h) => [h.id, props.store.hostSize(h.id)]));
});
const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;
/** The sidebar count spelled out, e.g. "45 workspaces in 23 projects". */
const listSummary = computed(() => `${plural(viewSize.value, "workspace")} in ${plural(projectCount.value, "project")}`);
const connectedHosts = computed(() => props.hosts.filter((h) => h.state === "connected").length);
const markerColor = (name: string) => {
  const key = name.toLowerCase();
  if (props.labelColors) {
    for (const map of Object.values(props.labelColors)) {
      const hit = map.get(key);
      if (hit) return hit;
    }
  }
  return resolveMarkerColor(name);
};
const availableLabels = computed(() => {
  if (!viewMenu.value) return [];
  props.store.version.value;
  const set = new Set<string>();
  for (const w of props.store.range(0, props.store.total)) {
    if (w.labels?.[0]) set.add(w.labels[0]);
  }
  return [...set].sort((a, b) => a.localeCompare(b));
});
const liveLabel = computed(() =>
  props.directoryState === "live"
    ? "Live"
    : props.directoryState === "paused"
      ? "Paused"
      : "Reconnecting",
);

function describeCounts({ needs_input, running, review }: BotSummary["counts"]) {
  return needs_input || running || review ? `Needs you ${needs_input}, running ${running}, to review ${review}` : "";
}
const countSummary = computed(() => describeCounts(props.counts));
const botStatus = computed(() => props.botSummary
  ? [describeCounts(props.botSummary.counts), ...props.botSummary.alerts].filter(Boolean).join(" · ") : "");
const selectedMode = computed(() => props.tab === "board" ? "board" : props.mode);
function compactCount(n: number) {
  return n > 99 ? "99+" : n;
}
function changeMode(event: KeyboardEvent) {
  const tabs = Array.from((event.currentTarget as HTMLElement).querySelectorAll<HTMLButtonElement>('[role="tab"]'));
  const index = tabs.indexOf(event.target as HTMLButtonElement);
  const next = tabs[(index + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length];
  next.focus();
  next.click();
}

defineExpose({
  /** The search shortcut (/ or ⌘K / Ctrl K). */
  focusSearch() {
    searchInput.value?.focus();
    searchInput.value?.select();
  },
  isSearchInput: (element: EventTarget | null) => !!element && element === searchInput.value,
  enterSelect(thread: WorkspaceSummary) {
    sessionListRef.value?.enterSelect(thread);
  },
});
</script>

<template>
  <aside class="sidebar">
    <slot />
    <div class="segmented mode-switch" role="tablist" aria-label="Sidebar mode" @keydown.left.right.prevent="changeMode">
      <button role="tab" aria-label="Projects" :aria-selected="selectedMode === 'projects'" :class="{ chosen: selectedMode === 'projects' }"
        :tabindex="selectedMode === 'projects' ? 0 : -1" :title="countSummary" @click="emit('switchMode', 'projects')">
        <Icon name="folder" :size="15" />Projects
        <span
          v-if="selectedMode !== 'projects' && (counts.needs_input || counts.running)"
          class="mode-badge"
          :class="counts.needs_input ? 'needs_input' : 'running'"
        >{{ compactCount(counts.needs_input || counts.running) }}</span>
      </button>
      <button role="tab" aria-label="Bot" :aria-selected="selectedMode === 'bot'" :class="{ chosen: selectedMode === 'bot' }"
        :tabindex="selectedMode === 'bot' ? 0 : -1" :title="botStatus" @click="emit('switchMode', 'bot')">
        <Icon name="bot" :size="15" />Bot
        <template v-if="selectedMode !== 'bot' && botSummary">
          <span v-if="botSummary.alerts.length" class="mode-badge needs_input"><Icon name="alert" :size="13" /></span>
          <span v-else-if="botSummary.enabled && (botSummary.counts.needs_input || botSummary.counts.running)" class="mode-badge"
            :class="botSummary.counts.needs_input ? 'needs_input' : 'running'">{{ compactCount(botSummary.counts.needs_input || botSummary.counts.running) }}</span>
        </template>
      </button>
      <button role="tab" aria-label="Tasks" :aria-selected="selectedMode === 'board'" :class="{ chosen: selectedMode === 'board' }"
        :tabindex="selectedMode === 'board' ? 0 : -1" title="Tasks" @click="emit('openTab', 'board')">
        <Icon name="board" :size="15" />Tasks
      </button>
    </div>
    <slot v-if="mode === 'bot'" name="bot-sidebar" />
    <template v-else>
    <nav class="side-nav" aria-label="Pages">
      <label class="side-row side-search" :class="{ active: !!query }">
        <Icon name="search" :size="15" />
        <input
          ref="searchInput"
          v-model="query"
          type="search"
          placeholder="Search"
          aria-label="Search sessions, projects, hosts"
          aria-keyshortcuts="/ Control+K Meta+K"
        />
        <button type="button" class="kbd-btn hide-sm" title="Open Command Center" @click.stop.prevent="emit('openCommandCenter')"><kbd>{{ isMac ? "⌘K" : "Ctrl K" }}</kbd></button>
      </label>
    </nav>
    <div class="side-section">
      <span class="side-label">{{ listMode === "projects" ? "Workspaces" : listMode === "status" ? "By status" : "Recent" }}</span>
      <!-- Always the number of workspaces listed: the same unit as the host chips. -->
      <span class="list-summary" :title="listSummary" :aria-label="listSummary">{{ viewSize }}</span>
      <button
        class="icon-btn side-tool"
        aria-label="Add project"
        title="Add project"
        @click="emit('addProject')"
      >
        <Icon name="plus" :size="15" />
      </button>
      <button
        class="icon-btn side-tool"
        :class="{ chosen: viewMenu || hideDone || hostFilter !== null || labelFilter !== null || listMode !== 'projects' }"
        aria-label="View options"
        title="Group and filter"
        :aria-expanded="viewMenu"
        @click="viewMenu = !viewMenu"
      >
        <Icon name="sliders" :size="15" />
      </button>
    </div>
    <div v-if="labelFilter" class="active-host-filter" role="group" aria-label="Active marker filter">
      <button class="active-host-label" @click="viewMenu = true">
        <Icon name="layers" :size="13" />
        <span>Mark: {{ labelFilter }}</span>
      </button>
      <button class="icon-btn" aria-label="Clear marker filter" title="Show all" @click="labelFilter = null"><Icon name="close" :size="13" /></button>
    </div>
    <div v-if="hostFilter" class="active-host-filter" role="group" aria-label="Active host filter">
      <button class="active-host-label" :title="'Filtered by host: ' + (hostLabels.get(hostFilter) ?? hostFilter)" @click="viewMenu = true">
        <Icon name="server" :size="13" />
        <span>Host: {{ hostLabels.get(hostFilter) ?? hostFilter }}</span>
      </button>
      <button class="icon-btn" aria-label="Clear host filter" title="Show all hosts" @click="hostFilter = null"><Icon name="close" :size="13" /></button>
    </div>
    <div v-if="viewMenu" class="view-menu">
      <div class="segmented segmented-sm" role="radiogroup" aria-label="Group sessions">
        <button role="radio" :aria-checked="listMode === 'projects'" :class="{ chosen: listMode === 'projects' }" @click="listMode = 'projects'">
          By project
        </button>
        <button role="radio" :aria-checked="listMode === 'recent'" :class="{ chosen: listMode === 'recent' }" @click="listMode = 'recent'">Recent</button>
        <button role="radio" :aria-checked="listMode === 'status'" :class="{ chosen: listMode === 'status' }" @click="listMode = 'status'">Status</button>
      </div>
      <label class="host-filter"><input v-model="hideDone" type="checkbox" /> Hide done</label>
      <div v-if="availableLabels?.length" class="host-filter" role="radiogroup" aria-label="Filter by marker">
        <button role="radio" :aria-checked="labelFilter === null" :class="{ chosen: labelFilter === null }" @click="labelFilter = null">All marks</button>
        <button v-for="lbl in availableLabels" :key="lbl" role="radio" :aria-checked="labelFilter === lbl" :class="{ chosen: labelFilter === lbl }" @click="labelFilter = labelFilter === lbl ? null : lbl">
          <span class="label-dot" :class="'lc-' + markerColor(lbl)"></span>{{ lbl }}
        </button>
      </div>
      <div v-if="hosts.length > 1" class="host-filter" role="radiogroup" aria-label="Filter by host">
        <button role="radio" :aria-checked="hostFilter === null" :class="{ chosen: hostFilter === null }" @click="hostFilter = null">
          All<span class="chip-count" :title="plural(sessionCount, 'workspace')">{{ sessionCount }}</span>
        </button>
        <button
          v-for="h in hosts"
          :key="h.id"
          role="radio"
          :aria-checked="hostFilter === h.id"
          :class="{ chosen: hostFilter === h.id }"
          :title="h.label + ' · ' + h.state"
          @click="hostFilter = h.id"
        >
          <span class="status-dot" :class="h.state === 'connected' ? 'is-idle-ok' : 'is-offline'"></span
          >{{ h.label }}<span class="chip-count" :title="plural(hostCounts.get(h.id) ?? 0, 'workspace')">{{ hostCounts.get(h.id) }}</span>
        </button>
      </div>
    </div>
    <SessionList
      ref="sessionListRef"
      :queues="queues"
      :mode="listMode"
      :preview-agent="previewAgent"
      :store="store"
      :host-labels="hostLabels"
      :host-states="hostStates"
      :label-colors="labelColors"
      :selected-key="selectedThread"
      :searching="!!query.trim()"
      @select="(key) => emit('select', key)"
      @read="thread => emit('read', thread)"
      @new="(group) => emit('new', group)"
      @menu="(thread, x, y) => emit('menu', thread, x, y)"
      @project-menu="(group, x, y) => emit('projectMenu', group, x, y)"
      @archive="(thread) => emit('archiveThread', thread)"
      @archive-many="(threads) => emit('archiveThreads', threads)"
    />
    </template>
    <UsagePanel :report="usage" :loading="usageLoading" @refresh="(reportId, hostIds) => emit('refreshUsage', reportId, hostIds)" @open="emit('openUsage')" />
    <div class="side-foot">
      <span class="live" :class="'is-' + directoryState" :title="'Directory stream: ' + directoryState">
        <span class="live-dot"></span>{{ liveLabel }}
      </span>
      <button
        v-if="mode === 'projects'"
        class="icon-btn"
        title="Import CLI session"
        aria-label="Import CLI session"
        @click="emit('openImportSession')"
      >
        <Icon name="download" :size="15" />
      </button>
      <button
        v-if="mode === 'projects'"
        class="icon-btn"
        title="Archived workspaces"
        aria-label="Archived workspaces"
        @click="emit('openArchived')"
      >
        <Icon name="archive" :size="15" />
      </button>
      <button
        class="icon-btn"
        :class="{ chosen: tab === 'schedules' }"
        title="Schedules"
        aria-label="Schedules"
        @click="emit('openTab', 'schedules')"
      >
        <Icon name="clock" :size="15" />
      </button>
      <button
        class="icon-btn foot-hosts"
        :class="{ chosen: tab === 'hosts' }"
        :title="`Hosts: ${connectedHosts} of ${hosts.length} connected`"
        :aria-label="`Hosts, ${connectedHosts} of ${hosts.length} connected`"
        @click="emit('openTab', 'hosts')"
      >
        <Icon name="server" :size="15" />
        <span v-if="connectedHosts < hosts.length" class="foot-alert" aria-hidden="true"></span>
      </button>
      <button
        class="icon-btn"
        :title="'Theme: ' + theme + ' (click to change)'"
        :aria-label="'Theme: ' + theme"
        @click="cycleTheme"
      >
        <Icon :name="theme === 'dark' ? 'moon' : theme === 'light' ? 'sun' : 'monitor'" :size="15" />
      </button>
      <button class="icon-btn" :class="{ chosen: tab === 'settings' }" title="Settings" aria-label="Settings" @click="emit('openTab', 'settings')">
        <Icon name="gear" :size="15" />
      </button>
    </div>
  </aside>
</template>

<style scoped>
.mode-switch {
  flex: none;
  display: grid;
  grid-template-columns: 1.35fr 1fr 1fr;
  container-type: inline-size;
  margin: 6px 0 8px;
}
.mode-switch button {
  display: flex;
  min-width: 0;
  align-items: center;
  justify-content: center;
  gap: 4px;
  padding: 0;
  height: 32px;
  font-weight: 550;
}
.mode-switch button:hover { color: var(--fg); }
.mode-badge {
  padding: 2px 4px;
  border-radius: 6px;
  font: 600 10px/1.2 var(--mono);
  background: color-mix(in srgb, currentColor 10%, transparent);
}
.mode-badge.needs_input { color: var(--warn); }
.mode-badge.running { color: var(--running); }
@container (max-width: 280px) {
  .mode-switch button > .icon { display: none; }
}
@container (max-width: 222px) {
  .mode-switch button { font-size: 12px; gap: 2px; }
  .mode-badge { padding-inline: 2px; }
}
@media (max-width: 760px) {
  .mode-switch button { height: 38px; font-size: 14px; }
}
</style>
