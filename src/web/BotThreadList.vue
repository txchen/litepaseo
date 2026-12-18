<script setup lang="ts">
import { computed, inject, onMounted, onUnmounted, ref, shallowRef, watch } from "vue";
import { AGENT_STATE_PRIORITY, scheduleAlert, type AgentState, type AgentSummary, type BotThread, type ForkContextResult, type WorkspaceLabelDef } from "../shared/wire.ts";
import { AUTO_TITLE } from "./auto-title.ts";
import ForkBotThread from "./ForkBotThread.vue";
import BotBoundSchedules from "./BotBoundSchedules.vue";
import BotThreadMenu, { type BotThreadAction } from "./BotThreadMenu.vue";
import { confirmAction } from "./confirm.ts";
import Icon from "./Icon.vue";
import LabelsDialog from "./LabelsDialog.vue";
import RenameThread from "./RenameThread.vue";
import ResultPreview from "./ResultPreview.vue";
import { safeGetItem, safeSetItem } from "./safe-storage.ts";
import { relativeAge } from "./timeline-display.ts";
import { agentPath, type Api } from "./use-api.ts";
import type { BotSession } from "./use-bot-session.ts";
import { dialogOpen } from "./use-dialog.ts";

const props = defineProps<{
  api: Api; busy: boolean; action: (fn: () => Promise<void>) => Promise<void>; session: BotSession;
}>();
const emit = defineEmits<{
  select: [id: string, expectNew?: boolean]; new: []; showList: []; settings: []; schedules: []; error: [message: string];
}>();
const { state, live, threads, agents, waitingDispatches, schedules, threadId, menu, openMenu } = props.session;
const scheduleAlerts = computed(() => schedules.value.filter(scheduleAlert).length);
const now = ref(Date.now());
const fullTime = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
const search = ref<HTMLInputElement | null>(null);
const query = ref(""), viewMenu = ref(false), byStatus = ref(false);
const hideDone = ref(safeGetItem("litepaseo-bot-hide-done") === "true");
watch(hideDone, hide => safeSetItem("litepaseo-bot-hide-done", String(hide)));
defineExpose({ focusSearch() { search.value?.focus(); search.value?.select(); } });

const labelFilter = ref<string | null>(null);
const definitions = shallowRef<WorkspaceLabelDef[]>([]);
const hostId = computed(() => state.value?.config?.enabled ? state.value.config.hostId : null);
const problem = computed(() => state.value?.hosts.find(h => h.id === hostId.value)?.problem);
let labelRequest = 0;
async function loadLabels() {
  const request = ++labelRequest;
  if (!hostId.value || problem.value) return;
  try {
    const { labels } = await props.api("/bot/labels");
    if (request === labelRequest) definitions.value = labels;
  } catch { /* Offline hosts can still show and filter cached label names. */ }
}
watch([hostId, problem, live], () => { if (live.value) void loadLabels(); }, { immediate: true });
const colors = computed(() => new Map(definitions.value.map(l => [l.name, l.color])));
const availableLabels = computed(() => {
  const names = new Set(colors.value.keys());
  for (const t of threads.value) for (const name of t.labels ?? []) names.add(name);
  return [...names].sort((a, b) => a.localeCompare(b));
});
function filterLabel(name: string) {
  labelFilter.value = labelFilter.value === name ? null : name;
  viewMenu.value = false;
}

const archived = shallowRef<BotThread[] | null>(null);
const archiveQuery = ref("");
const offset = ref<number | null>(null), loading = ref(false);
const archiveRows = computed(() => archived.value?.filter(t => matches(t, archiveQuery.value.trim().toLowerCase())) ?? []);
let archiveRequest = 0;
async function loadArchived(start = 0) {
  const id = ++archiveRequest;
  loading.value = true;
  try {
    const result = await props.api(`/bot/threads/archived?offset=${start}`);
    if (id !== archiveRequest) return;
    if (!start) archiveQuery.value = "";
    archived.value = [...(start ? archived.value ?? [] : []), ...result.items];
    offset.value = result.nextOffset;
  } catch (e) { if (id === archiveRequest) emit("error", (e as Error).message); }
  finally { if (id === archiveRequest) loading.value = false; }
}

const statusLabels: Record<AgentState, string> = { needs_input: "Needs you", failed: "Failed", running: "Running", waiting: "Waiting", unread: "Unread", done: "Done" };
const dot = (state: AgentState) => state === "needs_input" ? "attention" : state === "failed" ? "error" : state;
type Row = { thread: BotThread; latest?: AgentSummary; status: AgentState; unread: boolean; dispatches: number; attention: boolean };
const rows = computed(() => {
  const result = new Map<string, Row>();
  for (const thread of threads.value) result.set(thread.workspaceId, {
    thread, status: thread.unread ? "unread" : "done", unread: !!thread.unread, dispatches: 0, attention: false,
  });
  for (const d of waitingDispatches.value) {
    const row = result.get(d.botWorkspaceId);
    if (!row) continue;
    row.dispatches++;
    row.attention ||= d.state === "needs_input";
    row.status = row.attention ? "needs_input" : "waiting";
  }
  for (const a of agents.value) {
    const row = a.workspaceId && result.get(a.workspaceId);
    if (!row) continue;
    if (!row.latest || a.activityAt > row.latest.activityAt) row.latest = a;
    row.unread ||= a.unread || a.state === "unread";
    const status = a.state === "done" && a.unread ? "unread" : a.state;
    if (AGENT_STATE_PRIORITY[status] < AGENT_STATE_PRIORITY[row.status]) row.status = status;
  }
  return result;
});
const time = (row: Row) => row.latest?.activityAt || row.thread.createdAt;
const matches = (t: BotThread, text: string) => !text || t.title.toLowerCase().includes(text) || t.labels?.some(l => l.toLowerCase().includes(text));
const groups = computed(() => {
  const text = query.value.trim().toLowerCase();
  const filtered = [...rows.value.values()].filter(({ thread, status }) => (!hideDone.value || status !== "done") &&
    (!labelFilter.value || thread.labels?.includes(labelFilter.value)) && matches(thread, text)).sort((a, b) => time(b) - time(a));
  const groups = byStatus.value
    ? Object.entries(statusLabels).map(([state, label]) => ({ label, items: filtered.filter(row => row.status === state) }))
    : [true, false].map(pinned => ({ label: pinned ? "Pinned" : "Recent", items: filtered.filter(row => row.thread.pinned === pinned) }));
  return groups.filter(g => g.items.length);
});
const visible = computed(() => groups.value.flatMap(g => g.items.map(row => row.thread)));

const selected = ref(new Set<string>());
const selecting = computed(() => selected.value.size > 0);
let anchor: string | null = null;
function selectItems(items: BotThread[]) {
  anchor = items[0]?.workspaceId ?? null;
  selected.value = new Set(items.map(t => t.workspaceId));
}
watch(visible, items => {
  if (!selecting.value) return;
  const ids = new Set(items.map(t => t.workspaceId));
  for (const id of selected.value) if (!ids.has(id)) selected.value.delete(id);
});
function open(t: BotThread, shift: boolean) {
  dismissPreview();
  if (!selecting.value && !shift) return emit("select", t.workspaceId);
  if (shift) {
    const from = visible.value.findIndex(item => item.workspaceId === (selecting.value ? anchor : threadId.value));
    const to = visible.value.indexOf(t);
    if (from >= 0 && to >= 0) {
      anchor = visible.value[from].workspaceId;
      for (const item of visible.value.slice(Math.min(from, to), Math.max(from, to) + 1)) selected.value.add(item.workspaceId);
      return;
    }
  }
  anchor = t.workspaceId;
  if (!selected.value.delete(t.workspaceId)) selected.value.add(t.workspaceId);
}

const menuRow = computed(() => menu.value && rows.value.get(menu.value.workspaceId));
watch(menuRow, row => { if (!row) menu.value = null; });
const renaming = shallowRef<BotThread | null>(null), labeling = shallowRef<BotThread | null>(null);
const path = (t: BotThread) => `/bot/threads/${encodeURIComponent(t.workspaceId)}`;
const autoTitle = inject(AUTO_TITLE, computed(() => null));
const forking = shallowRef<{ thread: BotThread; context: ForkContextResult } | null>(null);
function threadAgent(t: BotThread) {
  const selected = props.session.agentKey.value;
  return (threadId.value === t.workspaceId && agents.value.find(a => a.workspaceId === t.workspaceId && a.key === selected))
    || rows.value.get(t.workspaceId)?.latest;
}
function submitFork(title: string, prompt: string) {
  const fork = forking.value;
  if (!fork || props.busy) return;
  void props.action(async () => {
    const { workspaceId } = await props.api("/bot/threads", "POST", { title, prompt, attachments: [fork.context.attachment] }, 180_000);
    if (forking.value !== fork) return;
    forking.value = null;
    emit("select", workspaceId, true);
  });
}
function pick(op: BotThreadAction, t: BotThread) {
  if (op === "auto-title" || op === "fork") {
    const agent = threadAgent(t);
    if (!agent || props.busy) return;
    if (op === "auto-title") {
      renaming.value = null;
      return autoTitle.value?.(agent, t);
    }
    return props.action(async () => {
      const context: ForkContextResult = await props.api(agentPath(agent) + "/fork-context", "POST", {}, 60_000);
      if (!context.attachment) throw new Error("No conversation context to fork.");
      if (hostId.value === t.hostId) forking.value = { thread: t, context };
    });
  }
  if (op === "rename") { renaming.value = t; return; }
  if (op === "labels") { labeling.value = t; return; }
  if (op === "select") {
    // The chat header can also open this menu, even while the thread is filtered out.
    if (!visible.value.includes(t)) {
      query.value = "";
      labelFilter.value = null;
      if (rows.value.get(t.workspaceId)?.status === "done") hideDone.value = false;
    }
    selectItems([t]);
    emit("showList");
    return;
  }
  if (op === "archive" || op === "delete") return remove([t], op);
  void props.action(async () => {
    const leave = op === "unread" && t.workspaceId === threadId.value;
    if (leave) props.session.leaveUnread();
    try {
      await props.api(`${path(t)}/${op}`, "POST", op === "pin" ? { pinned: !t.pinned } : {});
    } catch (error) {
      if (leave && !threadId.value) props.session.select(t.workspaceId);
      throw error;
    }
    if (leave && !threadId.value) emit("showList");
  });
}
function rename(title: string | null) {
  const t = renaming.value;
  if (!t || !title) return;
  void props.action(async () => {
    await props.api(`${path(t)}/title`, "POST", { title });
    renaming.value = null;
  });
}
function restore(t: BotThread) {
  void props.action(async () => {
    await props.api(`${path(t)}/restore`, "POST", {}, 120_000);
    archived.value = null;
    props.session.select(t.workspaceId, true);
    emit("select", t.workspaceId);
  });
}

type Removal = { items: BotThread[]; operation: "archive" | "delete"; title: string; ids: Set<string> };
const removal = shallowRef<Removal | null>(null);
watch(hostId, () => {
  archiveRequest++;
  definitions.value = [];
  labelFilter.value = null;
  menu.value = null;
  archived.value = null;
  loading.value = false;
  renaming.value = labeling.value = null;
  forking.value = null;
  removal.value = null;
  selectItems([]);
});
const bound = (ids: Set<string>) => schedules.value.filter(s => s.status === "active" && s.targetMode === "thread" && s.targetWorkspaceId && ids.has(s.targetWorkspaceId));
async function remove(items: BotThread[], operation: Removal["operation"]) {
  dismissPreview();
  if (!items.length || props.busy) return;
  const label = operation === "delete" ? "Delete" : "Archive";
  const title = `${label} ${items.length === 1 ? `“${items[0].title}”` : `${items.length} threads`}?`;
  const request = { items, operation, title, ids: new Set(items.map(t => t.workspaceId)) };
  if (bound(request.ids).length) { removal.value = request; return; }
  if (await confirmAction({ title, confirmLabel: label, danger: operation === "delete",
    message: operation === "delete" ? "This thread will also be hidden from Archived. The host keeps its history."
      : `You can restore ${items.length === 1 ? 'it' : 'them'} from Archived.` })) void performRemoval(request);
}
async function performRemoval(request: Removal, retarget?: string) {
  const affected = new Set(bound(request.ids).map(s => s.targetWorkspaceId));
  removal.value = null;
  await props.action(async () => {
    const deleting = request.operation === "delete";
    for (const t of request.items) {
      // If a new binding appears after confirmation, let the server reject it rather than silently pausing it.
      const options = retarget === undefined || !affected.has(t.workspaceId) ? {}
        : retarget ? { scheduleAction: "retarget", retargetWorkspaceId: retarget } : { scheduleAction: "pause" };
      try {
        await props.api(deleting ? path(t) : `${path(t)}/archive`, deleting ? "DELETE" : "POST", options, 120_000);
      } catch (error) {
        if (request.items.length === 1) throw error;
        throw new Error(`Archive stopped at “${t.title}”. ${(error as Error).message}`);
      }
      selected.value.delete(t.workspaceId);
      archived.value = null;
      if (t.workspaceId === threadId.value) emit("showList");
    }
  });
}

const hover = matchMedia("(min-width: 761px) and (hover: hover) and (pointer: fine)");
const card = ref<{ id: string; left: number; top: number } | null>(null);
const preview = computed(() => card.value && rows.value.get(card.value.id));
let cardTimer: ReturnType<typeof setTimeout> | undefined;
function holdPreview() { clearTimeout(cardTimer); }
function dismissPreview() { holdPreview(); card.value = null; }
function leavePreview() { holdPreview(); cardTimer = setTimeout(dismissPreview, 180); }
function startPreview(event: PointerEvent, row: Row) {
  if (!hover.matches || event.pointerType === "touch" || selecting.value || menu.value || !row.latest) return;
  dismissPreview();
  const el = event.currentTarget as HTMLElement;
  cardTimer = setTimeout(() => {
    if (!el.isConnected || !el.matches(":hover") || dialogOpen()) return;
    const rect = el.getBoundingClientRect();
    card.value = { id: row.thread.workspaceId, top: Math.max(8, Math.min(rect.top - 4, innerHeight - 300)), left: Math.min(rect.right + 10, innerWidth - 308) };
  }, 420);
}
watch([menu, selecting], dismissPreview);
watch(visible, list => { if (card.value && !list.some(t => t.workspaceId === card.value?.id)) dismissPreview(); });
function keydown(event: KeyboardEvent) {
  if (event.key !== "Escape" || event.defaultPrevented || dialogOpen()) return;
  dismissPreview();
  if (selecting.value) { event.preventDefault(); selectItems([]); }
  else if (viewMenu.value) viewMenu.value = false;
  else if (event.target === search.value && query.value) { event.preventDefault(); query.value = ""; }
}
let ageTimer: ReturnType<typeof setInterval>;
function syncAge() {
  clearInterval(ageTimer);
  if (document.hidden) return dismissPreview();
  now.value = Date.now();
  ageTimer = setInterval(() => { now.value = Date.now(); }, 60_000);
}
onMounted(() => {
  syncAge();
  document.addEventListener("visibilitychange", syncAge);
  window.addEventListener("keydown", keydown);
  window.addEventListener("resize", dismissPreview);
});
onUnmounted(() => {
  clearInterval(ageTimer);
  document.removeEventListener("visibilitychange", syncAge);
  dismissPreview();
  window.removeEventListener("keydown", keydown);
  window.removeEventListener("resize", dismissPreview);
});
</script>

<template>
  <section v-if="!state || !state.config?.enabled" class="bot-threads bot-hint">
    <p class="row-sub">{{ state ? 'Bot not enabled yet' : 'Connecting to Bot…' }}</p>
    <button v-if="state" class="btn" @click="emit('settings')">Enable Bot</button>
  </section>
  <section v-else class="bot-threads">
    <header>
      <strong>Bot</strong><span class="grow"></span>
      <button class="btn btn-sm" :disabled="busy" @click="emit('new')"><Icon name="plus" :size="14" />New thread</button>
      <button class="icon-btn" aria-label="Bot settings" title="Bot settings" @click="emit('settings')"><Icon name="gear" :size="15" /></button>
    </header>
    <div class="search-tools">
      <label class="side-row side-search" :class="{ active: query }">
        <Icon name="search" :size="15" />
        <input ref="search" v-model="query" type="search" placeholder="Search threads…" aria-label="Search threads" aria-keyshortcuts="/" />
      </label>
      <button class="icon-btn side-tool" aria-label="View options" title="Group and filter" :aria-expanded="viewMenu"
        :class="{ chosen: viewMenu || hideDone || byStatus || labelFilter }" @click="viewMenu = !viewMenu"><Icon name="sliders" :size="15" /></button>
    </div>
    <div v-if="labelFilter" class="active-host-filter" role="group" aria-label="Active label filter">
      <button class="active-host-label" @click="viewMenu = true"><Icon name="layers" :size="13" /><span>Label: {{ labelFilter }}</span></button>
      <button class="icon-btn" aria-label="Clear label filter" title="Show all labels" @click="labelFilter = null"><Icon name="close" :size="13" /></button>
    </div>
    <div v-if="viewMenu" class="view-menu">
      <div class="segmented segmented-sm" role="radiogroup" aria-label="Group threads">
        <button role="radio" :aria-checked="!byStatus" :class="{ chosen: !byStatus }" @click="byStatus = false">Recent</button>
        <button role="radio" :aria-checked="byStatus" :class="{ chosen: byStatus }" @click="byStatus = true">Status</button>
      </div>
      <label class="host-filter"><input v-model="hideDone" type="checkbox" /> Hide done</label>
      <div v-if="availableLabels.length" class="host-filter" role="radiogroup" aria-label="Filter by label">
        <button role="radio" :aria-checked="!labelFilter" :class="{ chosen: !labelFilter }" @click="labelFilter = null">All labels</button>
        <button v-for="name in availableLabels" :key="name" role="radio" :aria-checked="labelFilter === name" :class="{ chosen: labelFilter === name }" @click="filterLabel(name)">
          <span class="label-dot" :class="'lc-' + (colors.get(name) ?? 'blue')"></span><span class="truncate">{{ name }}</span>
        </button>
      </div>
    </div>
    <button v-if="scheduleAlerts" class="side-row attention" aria-live="polite" @click="emit('schedules')">⏰ {{ scheduleAlerts }} paused · Review schedules</button>
    <nav aria-label="Bot threads" @scroll.passive="dismissPreview">
      <template v-for="group in groups" :key="group.label">
        <p class="side-label">{{ group.label }}<span v-if="byStatus"> · {{ group.items.length }}</span></p>
        <div v-for="row in group.items" :key="row.thread.workspaceId" class="bot-row"
          :class="{ chosen: !selecting && threadId === row.thread.workspaceId, 'is-selected': selected.has(row.thread.workspaceId), unread: row.unread }"
          @contextmenu.prevent="!selecting && openMenu(row.thread, $event)" @pointerenter="startPreview($event, row)" @pointerleave="leavePreview">
          <button class="bot-open" :aria-label="row.thread.title" :title="fullTime.format(time(row))" :role="selecting ? 'checkbox' : undefined"
            :aria-checked="selecting ? selected.has(row.thread.workspaceId) : undefined" @click="open(row.thread, $event.shiftKey)">
            <span v-if="selecting" class="session-check" :class="{ checked: selected.has(row.thread.workspaceId) }" aria-hidden="true">
              <Icon v-if="selected.has(row.thread.workspaceId)" name="check" :size="11" />
            </span>
            <span v-else class="session-dot"><span v-if="row.status !== 'done'" class="status-dot" :class="'is-' + dot(row.status)" :title="statusLabels[row.status]"></span></span>
            <span class="session-title"><Icon v-if="row.thread.pinned" name="pin" :size="11" class="pin-mark" /><span v-if="row.thread.scheduleId" title="Dedicated schedule thread">⏰ </span>{{ row.thread.title }}</span>
          </button>
          <div v-if="row.thread.labels?.length && !selecting" class="thread-labels">
            <button v-for="name in row.thread.labels.slice(0, 2)" :key="name" class="thread-label ws-label-pill" :class="'lc-' + (colors.get(name) ?? 'blue')" :title="'Filter by ' + name" @click="filterLabel(name)">
              <span class="label-dot"></span><span class="truncate">{{ name }}</span>
            </button>
          </div>
          <span v-if="row.dispatches" class="badge" :class="{ attention: row.attention }" title="Active dispatches">{{ row.attention ? '!' : '↗' }} {{ row.dispatches }}</span>
          <span class="session-age" :title="fullTime.format(time(row))">{{ relativeAge(time(row), now) }}</span>
          <template v-if="!selecting">
            <button class="row-quick-archive" :aria-label="'Archive ' + row.thread.title" title="Archive thread" :disabled="busy" @click="remove([row.thread], 'archive')"><Icon name="archive" :size="14" /></button>
            <button class="row-more" :aria-label="'Actions for ' + row.thread.title" title="Thread actions" aria-haspopup="menu" @click="openMenu(row.thread, $event)"><Icon name="more" :size="16" /></button>
          </template>
        </div>
      </template>
      <div v-if="!groups.length" class="list-empty">{{ threads.length ? 'No threads match.' : 'No threads yet.' }}</div>
    </nav>
    <div v-if="selecting" class="select-bar" role="region" aria-label="Batch thread actions">
      <button class="link-btn" @click="selectItems(visible)">Select all</button>
      <button class="btn btn-sm btn-danger" :disabled="busy" @click="remove(visible.filter(t => selected.has(t.workspaceId)), 'archive')">Archive ({{ selected.size }})</button>
      <button class="icon-btn" aria-label="Cancel selection" title="Cancel (Esc)" @click="selectItems([])"><Icon name="close" :size="14" /></button>
    </div>
    <button v-else class="side-row" :disabled="loading" :aria-expanded="!!archived" @click="archived ? archived = null : loadArchived()"><Icon name="archive" :size="15" />Archived</button>
    <section v-if="archived && !selecting" class="archive-drawer">
      <label v-if="archived.length > 1" class="side-row side-search"><Icon name="search" :size="15" />
        <input v-model="archiveQuery" type="search" placeholder="Search archived threads…" aria-label="Search archived threads" />
      </label>
      <p v-if="!archiveRows.length" class="row-sub">{{ archived.length ? 'No threads match.' : 'No archived threads' }}</p>
      <div v-for="t in archiveRows" :key="t.workspaceId" class="archive-row"><span class="session-title" :title="t.title">{{ t.title }}</span>
        <span v-if="t.archivedAt" class="session-age" :title="fullTime.format(t.archivedAt)">{{ relativeAge(t.archivedAt, now) }}</span>
        <button class="btn btn-sm btn-outline" :disabled="busy" @click="restore(t)">Restore</button>
      </div>
      <button v-if="offset !== null" class="btn btn-sm" :disabled="loading" @click="loadArchived(offset)">More</button>
    </section>
  </section>
  <Teleport to="body">
    <div v-if="card && preview?.latest" class="thread-card" :style="{ top: card.top + 'px', left: card.left + 'px' }" role="group" aria-label="Thread preview"
      @pointerenter="holdPreview" @pointerleave="leavePreview">
      <p class="thread-card-title">{{ preview.thread.title }}</p>
      <ResultPreview :agent="preview.latest" />
    </div>
    <BotThreadMenu v-if="menu && menuRow" :key="`${menu.workspaceId}:${menu.x}:${menu.y}`" :at="menu" :thread="menuRow.thread" :unread="menuRow.unread"
      :has-agent="!!threadAgent(menuRow.thread)" :auto-title-ready="!!autoTitle" @close="menu = null" @pick="pick" />
    <RenameThread v-if="renaming" :thread="renaming" :busy="busy" :auto-title-ready="!!autoTitle && !!threadAgent(renaming)"
      @auto-title="pick('auto-title', renaming)" @close="renaming = null" @save="rename" />
    <ForkBotThread v-if="forking" :thread="forking.thread" :item-count="forking.context.itemCount" :busy="busy"
      @close="forking = null" @submit="submitFork" />
    <LabelsDialog v-if="labeling" :thread="labeling" :api="api" @close="labeling = null" @changed="loadLabels" />
    <BotBoundSchedules v-if="removal" :title="removal.title" :operation="removal.operation" :bound="bound(removal.ids)" :busy="busy"
      :targets="threads.filter(t => !removal!.ids.has(t.workspaceId))" @close="removal = null" @confirm="performRemoval(removal!, $event)" />
  </Teleport>
</template>

<style scoped>
.bot-threads { display: flex; flex-direction: column; flex: 1; min-height: 0; padding-bottom: 8px; }
.bot-threads > header, .search-tools, .bot-row, .archive-row, .bot-open, .thread-labels, .thread-label { display: flex; align-items: center; gap: 4px; }
.bot-threads > header { min-height: 40px; padding-inline: 8px 2px; font-size: 15px; }
.bot-hint { align-items: center; gap: 8px; padding-top: 16px; }
.search-tools { padding: 0 4px 6px 0; border-bottom: 1px solid var(--border); margin-bottom: 4px; }
.search-tools label, .bot-open { flex: 1; min-width: 0; }
.view-menu { max-height: 40%; overflow: auto; grid-template-columns: minmax(0, 1fr); }
.view-menu button { max-width: 100%; }
.view-menu input { width: auto; }
.segmented button { flex: 1; }
.truncate { white-space: nowrap; text-overflow: ellipsis; overflow: hidden; }
nav { flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; }
.bot-threads p { margin: 0; padding: 8px 8px 4px; font-size: 12px; color: var(--fg-muted); }
.bot-row, .archive-row { position: relative; min-height: 32px; padding: 0 8px 0 6px; margin-bottom: 2px; border-radius: 8px; gap: 6px; }
.bot-open { align-self: stretch; text-align: left; gap: 6px; }
.bot-open::after { content: ''; position: absolute; inset: 0; border-radius: 8px; }
.bot-row.chosen { background: var(--selected); }
.bot-row.is-selected { background: var(--accent-soft); }
.bot-row.unread .session-title { font-weight: 600; }
.bot-row:is(.chosen, .is-selected, .unread, :hover) .session-title { color: var(--fg); }
.thread-labels { max-width: 32%; min-width: 0; }
.thread-label {
  position: relative; min-width: 0; margin: 0;
  background: color-mix(in srgb, var(--label-color) 12%, transparent);
  color: color-mix(in srgb, var(--label-color) 32%, var(--fg));
}
.thread-label:hover { background: color-mix(in srgb, var(--label-color) 22%, transparent); }
.label-dot { width: 7px; height: 7px; }
.badge { padding-inline: 5px; white-space: nowrap; }
.attention { color: var(--warn); }
.select-bar { position: static; margin: 4px 0 0; padding: 4px 6px; flex-wrap: wrap; justify-content: space-between; }
.archive-drawer { max-height: 45%; overflow: auto; border-top: 1px solid var(--border); }
.archive-row { padding-block: 4px; }
@media (min-width: 761px) and (hover: hover) and (pointer: fine) {
  .bot-row:hover:not(.chosen, .is-selected) { background: var(--hover); }
  .bot-row .session-age { min-width: 48px; }
  .bot-row:is(:hover, :has(.row-more:focus-visible, .row-quick-archive:focus-visible)) .session-age:has(~ .row-more) { visibility: hidden; }
  .bot-row:hover :is(.row-more, .row-quick-archive) { opacity: 1; }
}
@media (max-width: 760px), (hover: none), (pointer: coarse) {
  .bot-row { min-height: 44px; }
  .bot-row:has(.row-more) { padding-right: 44px; }
  .bot-row .row-more { opacity: 0.7; width: 36px; height: 36px; }
  .row-quick-archive { display: none; }
  .thread-label { min-height: 22px; font-size: 11.5px; }
  .side-tool { width: 36px; height: 36px; }
}
</style>
