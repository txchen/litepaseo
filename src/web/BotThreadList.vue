<script setup lang="ts">
import { computed, inject, onMounted, onUnmounted, ref, shallowRef, watch } from "vue";
import { AGENT_STATE_PRIORITY, scheduleAlert, type AgentState, type AgentSummary, type BotFolder, type BotThread, type ForkContextResult, type WorkspaceLabelDef } from "../shared/wire.ts";
import { AUTO_TITLE } from "./auto-title.ts";
import BotBoundSchedules from "./BotBoundSchedules.vue";
import BotFolderDialog from "./BotFolderDialog.vue";
import BotFolderMenu, { type BotFolderAction } from "./BotFolderMenu.vue";
import BotThreadMenu, { type BotThreadAction } from "./BotThreadMenu.vue";
import ForkBotThread from "./ForkBotThread.vue";
import { confirmAction } from "./confirm.ts";
import Icon from "./Icon.vue";
import RenameThread from "./RenameThread.vue";
import ResultPreview from "./ResultPreview.vue";
import { safeGetItem, safeSetItem } from "./safe-storage.ts";
import { applyThreadMarker, resolveMarkerColor, type MarkerChoice } from "./thread-markers.ts";
import { relativeAge } from "./timeline-display.ts";
import { agentPath, type Api } from "./use-api.ts";
import type { BotSession } from "./use-bot-session.ts";
import { dialogOpen } from "./use-dialog.ts";

const props = defineProps<{
  api: Api; busy: boolean; action: (fn: () => Promise<void>) => Promise<void>; session: BotSession;
}>();
const emit = defineEmits<{
  select: [id: string, expectNew?: boolean];
  new: [folderId?: string | null];
  showList: [];
  settings: [];
  schedules: [];
  error: [message: string];
}>();

const { state, live, folders, threads, agents, waitingDispatches, schedules, threadId, menu, openMenu } = props.session;
const scheduleAlerts = computed(() => schedules.value.filter(scheduleAlert).length);
const now = ref(Date.now());
const fullTime = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
const search = ref<HTMLInputElement | null>(null);
const query = ref(""), viewMenu = ref(false);

const groupMode = ref<"folders" | "status">(safeGetItem("litepaseo-bot-group-mode") === "status" ? "status" : "folders");
watch(groupMode, mode => safeSetItem("litepaseo-bot-group-mode", mode));
const quickTab = ref<"all" | "active" | "marked">(safeGetItem("litepaseo-bot-hide-done") === "true" ? "active" : "all");
watch(quickTab, tab => safeSetItem("litepaseo-bot-hide-done", String(tab === "active")));
const separateScheduled = ref(safeGetItem("litepaseo-bot-separate-scheduled") !== "false");
watch(separateScheduled, sep => safeSetItem("litepaseo-bot-separate-scheduled", String(sep)));

function loadCollapsed(): Set<string> {
  try {
    const parsed = JSON.parse(safeGetItem("litepaseo-bot-collapsed") ?? "[]");
    return new Set(Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : []);
  } catch {
    return new Set();
  }
}
const collapsed = ref<Set<string>>(loadCollapsed());
function saveCollapsed() {
  safeSetItem("litepaseo-bot-collapsed", JSON.stringify([...collapsed.value]));
}
function isCollapsed(key: string) {
  return !query.value.trim() && !labelFilter.value && quickTab.value !== "marked" && collapsed.value.has(key);
}
function toggleGroup(key: string) {
  const next = new Set(collapsed.value);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  collapsed.value = next;
  saveCollapsed();
}
function expandGroup(key: string) {
  if (!collapsed.value.has(key)) return;
  const next = new Set(collapsed.value);
  next.delete(key);
  collapsed.value = next;
  saveCollapsed();
}

defineExpose({ focusSearch() { search.value?.focus(); search.value?.select(); } });

const hostId = computed(() => state.value?.config?.enabled ? state.value.config.hostId : null);
const problem = computed(() => state.value?.hosts.find(h => h.id === hostId.value)?.problem);

const labelFilter = ref<string | null>(null);
const definitions = shallowRef<WorkspaceLabelDef[]>([]);
let labelRequest = 0;
async function loadLabels() {
  const request = ++labelRequest;
  if (!hostId.value || problem.value) return;
  try {
    const { labels } = await props.api("/bot/labels");
    if (request === labelRequest) definitions.value = labels;
  } catch { /* Offline hosts can still show and filter cached label names. */ }
}
watch([hostId, problem, live], ([nextHost], prev) => {
  if (prev && nextHost !== prev[0]) {
    labelRequest++;
    definitions.value = [];
    labelFilter.value = null;
  }
  if (live.value) void loadLabels();
}, { immediate: true });
const colors = computed(() => {
  const map = new Map<string, string>();
  for (const def of definitions.value) map.set(def.name.toLowerCase(), def.color);
  return map;
});
const markerColor = (name: string) => resolveMarkerColor(name, colors.value);
const availableLabels = computed(() => {
  const names = new Set<string>();
  for (const t of threads.value) if (t.labels?.[0]) names.add(t.labels[0]);
  return [...names].sort((a, b) => a.localeCompare(b));
});
function filterLabel(name: string) {
  labelFilter.value = labelFilter.value === name ? null : name;
  viewMenu.value = false;
}
function setMarker(thread: BotThread, marker: MarkerChoice | null) {
  if (props.busy) return;
  const existing = thread.labels ?? [];
  if (!marker && !existing.length) return;
  if (marker && existing.length === 1 && existing[0].toLowerCase() === marker.name.toLowerCase()) return;
  void props.action(async () => {
    const changed = await applyThreadMarker({
      api: props.api,
      labelsEndpoint: `${path(thread)}/labels`,
      existingLabels: existing,
      marker,
      colorOf: markerColor,
    });
    if (changed) void loadLabels();
  });
}

// Archived drawer with server-side search
const archived = shallowRef<BotThread[] | null>(null);
const archiveQuery = ref("");
const loadedArchiveQuery = ref("");
const offset = ref<number | null>(null), loading = ref(false);
let archiveRequest = 0;
let archiveSearchTimer: ReturnType<typeof setTimeout> | undefined;
function closeArchived() {
  clearTimeout(archiveSearchTimer);
  archiveRequest++;
  archived.value = null;
  archiveQuery.value = "";
  loadedArchiveQuery.value = "";
  offset.value = null;
  loading.value = false;
}
async function loadArchived(start = 0, q = archiveQuery.value) {
  clearTimeout(archiveSearchTimer);
  const id = ++archiveRequest;
  const trimmed = q.trim();
  loading.value = true;
  try {
    const params = new URLSearchParams({ offset: String(start) });
    if (trimmed) params.set("q", trimmed);
    const result = await props.api(`/bot/threads/archived?${params}`);
    if (id !== archiveRequest) return;
    if (!start) loadedArchiveQuery.value = trimmed;
    archived.value = [...(start ? archived.value ?? [] : []), ...result.items];
    offset.value = result.nextOffset;
  } catch (e) { if (id === archiveRequest) emit("error", (e as Error).message); }
  finally { if (id === archiveRequest) loading.value = false; }
}
watch(archiveQuery, value => {
  clearTimeout(archiveSearchTimer);
  if (archived.value === null) return;
  archiveSearchTimer = setTimeout(() => { void loadArchived(0, value); }, 220);
});

const statusLabels: Record<AgentState, string> = { needs_input: "Needs you", failed: "Failed", running: "Running", waiting: "Waiting", unread: "Unread", done: "Done" };
const dot = (status: AgentState) => status === "needs_input" ? "attention" : status === "failed" ? "error" : status;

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
const folderMap = computed(() => new Map(folders.value.map(f => [f.id, f])));
const activeCount = computed(() => [...rows.value.values()].filter(r => r.status !== "done").length);
const markedCount = computed(() => [...rows.value.values()].filter(r => !!r.thread.labels?.length).length);

function matches(row: Row, text: string) {
  if (!text) return true;
  if (row.thread.title.toLowerCase().includes(text)) return true;
  if (row.thread.labels?.some(l => l.toLowerCase().includes(text))) return true;
  const folder = row.thread.folderId ? folderMap.value.get(row.thread.folderId) : null;
  if (folder && folder.name.toLowerCase().includes(text)) return true;
  return false;
}

function groupStatus(items: Row[]): AgentState {
  let best: AgentState = "done";
  for (const r of items) {
    if (AGENT_STATE_PRIORITY[r.status] < AGENT_STATE_PRIORITY[best]) best = r.status;
  }
  return best;
}

interface ThreadGroup {
  key: string;
  label: string;
  kind: "pinned" | "folder" | "unfiled" | "scheduled" | "status";
  folder?: BotFolder;
  items: Row[];
  status: AgentState;
}

const groups = computed<ThreadGroup[]>(() => {
  const text = query.value.trim().toLowerCase();
  const searching = !!text || !!labelFilter.value || quickTab.value === "marked";
  const filtered = [...rows.value.values()]
    .filter(r => (quickTab.value !== "active" || r.status !== "done")
      && (quickTab.value !== "marked" || !!r.thread.labels?.length)
      && (!labelFilter.value || r.thread.labels?.some(l => l.toLowerCase() === labelFilter.value!.toLowerCase()))
      && matches(r, text))
    .sort((a, b) => time(b) - time(a));

  if (groupMode.value === "status") {
    return Object.entries(statusLabels)
      .map(([status, label]): ThreadGroup => {
        const items = filtered.filter(r => r.status === status);
        return { key: `status:${status}`, label, kind: "status", items, status: status as AgentState };
      })
      .filter(g => g.items.length > 0);
  }

  const out: ThreadGroup[] = [];
  const pinned: Row[] = [];
  const byFolder = new Map<string, Row[]>();
  for (const f of folders.value) byFolder.set(f.id, []);
  const scheduled: Row[] = [];
  const unfiled: Row[] = [];

  for (const row of filtered) {
    if (row.thread.pinned) {
      pinned.push(row);
    } else if (row.thread.folderId && byFolder.has(row.thread.folderId)) {
      byFolder.get(row.thread.folderId)!.push(row);
    } else if (separateScheduled.value && row.thread.scheduleId) {
      scheduled.push(row);
    } else {
      unfiled.push(row);
    }
  }

  if (pinned.length) {
    out.push({ key: "pinned", label: "Pinned", kind: "pinned", items: pinned, status: groupStatus(pinned) });
  }
  for (const folder of folders.value) {
    const items = byFolder.get(folder.id) ?? [];
    if (items.length || !searching) {
      out.push({ key: `folder:${folder.id}`, label: folder.name, kind: "folder", folder, items, status: groupStatus(items) });
    }
  }
  if (unfiled.length || (!searching && folders.value.length > 0 && dragThreadId.value !== null)) {
    out.push({
      key: "unfiled",
      label: folders.value.length ? "Unfiled" : "Recent",
      kind: "unfiled",
      items: unfiled,
      status: groupStatus(unfiled),
    });
  }
  if (scheduled.length) {
    out.push({ key: "scheduled", label: "Scheduled", kind: "scheduled", items: scheduled, status: groupStatus(scheduled) });
  }
  return out;
});

const visibleCount = computed(() => groups.value.reduce((sum, g) => sum + g.items.length, 0));

// Drag and drop: threads into folders/Unfiled, OR folders onto folders to reorder
const dragThreadId = ref<string | null>(null);
const dropTargetKey = ref<string | null>(null);
const dragFolderId = ref<string | null>(null);
const folderDropTarget = ref<{ id: string; position: "before" | "after" } | null>(null);

function onDragStart(event: DragEvent, thread: BotThread) {
  dismissPreview();
  dragFolderId.value = null;
  folderDropTarget.value = null;
  dragThreadId.value = thread.workspaceId;
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", thread.workspaceId);
  }
}
function onDragEnd() {
  dragThreadId.value = null;
  dropTargetKey.value = null;
}
function onFolderDragStart(event: DragEvent, folder: BotFolder) {
  dismissPreview();
  dragThreadId.value = null;
  dropTargetKey.value = null;
  dragFolderId.value = folder.id;
  folderDropTarget.value = null;
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", `folder:${folder.id}`);
  }
}
function onFolderDragEnd() {
  dragFolderId.value = null;
  folderDropTarget.value = null;
}
function canDropThreadOn(group: ThreadGroup) {
  return dragThreadId.value !== null && (group.kind === "folder" || group.kind === "unfiled");
}
function canDropFolderOn(group: ThreadGroup) {
  return dragFolderId.value !== null && group.kind === "folder" && group.folder!.id !== dragFolderId.value;
}
function onGroupDragOver(event: DragEvent, group: ThreadGroup) {
  if (canDropFolderOn(group)) {
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const position: "before" | "after" = event.clientY - rect.top < rect.height / 2 ? "before" : "after";
    folderDropTarget.value = { id: group.folder!.id, position };
    return;
  }
  if (!canDropThreadOn(group)) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
  dropTargetKey.value = group.key;
}
function onGroupDragLeave(event: DragEvent, group: ThreadGroup) {
  const el = event.currentTarget as HTMLElement | null;
  if (el?.contains(event.relatedTarget as Node | null)) return;
  if (dropTargetKey.value === group.key) dropTargetKey.value = null;
  if (group.folder && folderDropTarget.value?.id === group.folder.id) folderDropTarget.value = null;
}
function onGroupDrop(event: DragEvent, group: ThreadGroup) {
  if (canDropFolderOn(group)) {
    event.preventDefault();
    const sourceId = dragFolderId.value;
    const pos = folderDropTarget.value?.id === group.folder!.id ? folderDropTarget.value.position : "before";
    dragFolderId.value = null;
    folderDropTarget.value = null;
    if (sourceId) reorderFolder(sourceId, group.folder!.id, pos);
    return;
  }
  if (!canDropThreadOn(group)) return;
  event.preventDefault();
  const wsId = dragThreadId.value;
  dragThreadId.value = null;
  dropTargetKey.value = null;
  if (!wsId) return;
  const row = rows.value.get(wsId);
  if (!row) return;
  const targetFolderId = group.kind === "folder" ? group.folder!.id : null;
  if ((row.thread.folderId ?? null) === targetFolderId) return;
  void moveThread(row.thread, targetFolderId);
}

function submitFolderOrder(ids: string[]) {
  if (props.busy) return;
  void props.action(async () => {
    await props.api("/bot/folders/reorder", "POST", { ids });
  });
}
function shiftFolder(folder: BotFolder, delta: -1 | 1) {
  const list = folders.value.map(f => f.id);
  const idx = list.indexOf(folder.id);
  const next = idx + delta;
  if (idx < 0 || next < 0 || next >= list.length) return;
  [list[idx], list[next]] = [list[next], list[idx]];
  submitFolderOrder(list);
}
function reorderFolder(sourceId: string, targetId: string, position: "before" | "after") {
  const list = folders.value.map(f => f.id);
  const from = list.indexOf(sourceId);
  if (from < 0 || sourceId === targetId) return;
  list.splice(from, 1);
  const to = list.indexOf(targetId);
  if (to < 0) return;
  list.splice(position === "before" ? to : to + 1, 0, sourceId);
  if (list.every((id, i) => id === folders.value[i]?.id)) return;
  submitFolderOrder(list);
}

// Folder dialog & context menu
const folderDialog = shallowRef<{ folder?: BotFolder | null; moveThread?: BotThread } | null>(null);
const folderMenu = shallowRef<{ folder: BotFolder; x: number; y: number } | null>(null);
function openFolderMenu(folder: BotFolder, event: MouseEvent) {
  dismissPreview();
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
  const pointer = event.type === "contextmenu" && (event.clientX !== 0 || event.clientY !== 0);
  folderMenu.value = { folder, x: pointer ? event.clientX : rect.left, y: pointer ? event.clientY : rect.bottom + 4 };
}
watch(folders, list => {
  if (folderMenu.value && !list.some(f => f.id === folderMenu.value!.folder.id)) folderMenu.value = null;
  if (dragFolderId.value && !list.some(f => f.id === dragFolderId.value)) {
    dragFolderId.value = null;
    folderDropTarget.value = null;
  }
});
function saveFolder(name: string) {
  const dlg = folderDialog.value;
  if (!dlg || props.busy) return;
  void props.action(async () => {
    if (dlg.folder) {
      await props.api(`/bot/folders/${encodeURIComponent(dlg.folder.id)}`, "PATCH", { name });
      folderDialog.value = null;
    } else {
      const created = (await props.api("/bot/folders", "POST", { name })) as BotFolder;
      folderDialog.value = null;
      expandGroup(`folder:${created.id}`);
      if (dlg.moveThread) {
        await props.api(`/bot/threads/${encodeURIComponent(dlg.moveThread.workspaceId)}/folder`, "POST", { folderId: created.id });
      }
    }
  });
}
function pickFolderAction(op: BotFolderAction, folder: BotFolder) {
  if (op === "new-thread") {
    expandGroup(`folder:${folder.id}`);
    emit("new", folder.id);
    return;
  }
  if (op === "move-up") { shiftFolder(folder, -1); return; }
  if (op === "move-down") { shiftFolder(folder, 1); return; }
  if (op === "rename") {
    folderDialog.value = { folder };
    return;
  }
  if (op === "delete") {
    void (async () => {
      const count = threads.value.filter(t => t.folderId === folder.id).length;
      const ok = await confirmAction({
        title: `Delete folder “${folder.name}”?`,
        message: count ? `${count} thread${count === 1 ? "" : "s"} inside will move back to Unfiled. No threads will be deleted.` : "This empty folder will be removed.",
        confirmLabel: "Delete folder",
        danger: true,
      });
      if (!ok) return;
      void props.action(async () => {
        await props.api(`/bot/folders/${encodeURIComponent(folder.id)}`, "DELETE");
      });
    })();
  }
}
function moveThread(thread: BotThread, folderId: string | null) {
  if (props.busy) return;
  if (folderId) expandGroup(`folder:${folderId}`);
  else expandGroup("unfiled");
  void props.action(async () => {
    await props.api(`/bot/threads/${encodeURIComponent(thread.workspaceId)}/folder`, "POST", { folderId });
  });
}

// Thread actions
const menuRow = computed(() => menu.value && rows.value.get(menu.value.workspaceId));
watch(menuRow, row => { if (!row) menu.value = null; });
const renaming = shallowRef<BotThread | null>(null);
const path = (t: BotThread) => `/bot/threads/${encodeURIComponent(t.workspaceId)}`;
const autoTitle = inject(AUTO_TITLE, computed(() => null));
const forking = shallowRef<{ thread: BotThread; context: ForkContextResult } | null>(null);

function open(t: BotThread) {
  dismissPreview();
  emit("select", t.workspaceId);
}
function threadAgent(t: BotThread) {
  const selected = props.session.agentKey.value;
  return (threadId.value === t.workspaceId && agents.value.find(a => a.workspaceId === t.workspaceId && a.key === selected))
    || rows.value.get(t.workspaceId)?.latest;
}
function submitFork(title: string, prompt: string) {
  const fork = forking.value;
  if (!fork || props.busy) return;
  const folderId = fork.thread.folderId && folderMap.value.has(fork.thread.folderId) ? fork.thread.folderId : null;
  void props.action(async () => {
    const { workspaceId } = await props.api("/bot/threads", "POST", {
      title, prompt, attachments: [fork.context.attachment],
      ...(folderId ? { folderId } : {}),
    }, 180_000);
    if (forking.value !== fork) return;
    forking.value = null;
    emit("select", workspaceId, true);
  });
}
function pick(op: BotThreadAction, t: BotThread) {
  if (op === "new-folder") {
    folderDialog.value = { moveThread: t };
    return;
  }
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
    closeArchived();
    props.session.select(t.workspaceId, true);
    emit("select", t.workspaceId);
  });
}

type Removal = { items: BotThread[]; operation: "archive" | "delete"; title: string; ids: Set<string> };
const removal = shallowRef<Removal | null>(null);
watch(hostId, () => {
  closeArchived();
  menu.value = null;
  folderMenu.value = null;
  folderDialog.value = null;
  renaming.value = null;
  forking.value = null;
  removal.value = null;
});
const bound = (ids: Set<string>) => schedules.value.filter(s => s.status === "active" && s.targetMode === "thread" && s.targetWorkspaceId && ids.has(s.targetWorkspaceId));
async function remove(items: BotThread[], operation: Removal["operation"]) {
  dismissPreview();
  if (!items.length || props.busy) return;
  const label = operation === "delete" ? "Delete" : "Archive";
  const title = `${label} ${items.length === 1 ? `“${items[0].title}”` : `${items.length} threads`}?`;
  const request = { items, operation, title, ids: new Set(items.map(t => t.workspaceId)) };
  if (bound(request.ids).length) { removal.value = request; return; }
  if (await confirmAction({
    title, confirmLabel: label, danger: operation === "delete",
    message: operation === "delete" ? "This thread will also be hidden from Archived. The host keeps its history."
      : `You can restore ${items.length === 1 ? "it" : "them"} from Archived.`,
  })) void performRemoval(request);
}
async function performRemoval(request: Removal, retarget?: string) {
  const affected = new Set(bound(request.ids).map(s => s.targetWorkspaceId));
  removal.value = null;
  await props.action(async () => {
    const deleting = request.operation === "delete";
    for (const t of request.items) {
      const options = retarget === undefined || !affected.has(t.workspaceId) ? {}
        : retarget ? { scheduleAction: "retarget", retargetWorkspaceId: retarget } : { scheduleAction: "pause" };
      await props.api(deleting ? path(t) : `${path(t)}/archive`, deleting ? "DELETE" : "POST", options, 120_000);
      closeArchived();
      if (t.workspaceId === threadId.value) emit("showList");
    }
  });
}

// Hover preview card
const hover = matchMedia("(min-width: 761px) and (hover: hover) and (pointer: fine)");
const card = ref<{ id: string; left: number; top: number } | null>(null);
const preview = computed(() => card.value && rows.value.get(card.value.id));
let cardTimer: ReturnType<typeof setTimeout> | undefined;
function holdPreview() { clearTimeout(cardTimer); }
function dismissPreview() { holdPreview(); card.value = null; }
function leavePreview() { holdPreview(); cardTimer = setTimeout(dismissPreview, 180); }
function startPreview(event: PointerEvent, row: Row) {
  if (!hover.matches || event.pointerType === "touch" || menu.value || folderMenu.value || dragThreadId.value || !row.latest) return;
  dismissPreview();
  const el = event.currentTarget as HTMLElement;
  cardTimer = setTimeout(() => {
    if (!el.isConnected || !el.matches(":hover") || dialogOpen()) return;
    const rect = el.getBoundingClientRect();
    card.value = { id: row.thread.workspaceId, top: Math.max(8, Math.min(rect.top - 4, innerHeight - 300)), left: Math.min(rect.right + 10, innerWidth - 308) };
  }, 420);
}
watch([menu, folderMenu], dismissPreview);
watch(groups, list => {
  if (card.value && !list.some(g => g.items.some(r => r.thread.workspaceId === card.value?.id))) dismissPreview();
});

function keydown(event: KeyboardEvent) {
  if (event.key !== "Escape" || event.defaultPrevented || dialogOpen()) return;
  dismissPreview();
  if (viewMenu.value) viewMenu.value = false;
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
  clearTimeout(archiveSearchTimer);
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
      <strong>Bot</strong>
      <span v-if="threads.length" class="list-summary" :title="`${visibleCount} shown of ${threads.length} threads`">
        {{ visibleCount === threads.length ? threads.length : `${visibleCount}/${threads.length}` }}
      </span>
      <span class="grow"></span>
      <button class="icon-btn" aria-label="New folder" title="New folder" :disabled="busy" @click="folderDialog = {}">
        <Icon name="folder" :size="15" />
      </button>
      <button class="btn btn-sm" :disabled="busy" @click="emit('new')"><Icon name="plus" :size="14" />New</button>
      <button class="icon-btn" aria-label="Bot settings" title="Bot settings" @click="emit('settings')"><Icon name="gear" :size="15" /></button>
    </header>
    <div class="search-tools">
      <label class="side-row side-search" :class="{ active: query }">
        <Icon name="search" :size="15" />
        <input ref="search" v-model="query" type="search" placeholder="Search threads…" aria-label="Search threads" aria-keyshortcuts="/" />
      </label>
      <button class="icon-btn side-tool" aria-label="View options" title="Group and filter" :aria-expanded="viewMenu"
        :class="{ chosen: viewMenu || groupMode === 'status' || !separateScheduled || labelFilter }" @click="viewMenu = !viewMenu">
        <Icon name="sliders" :size="15" />
      </button>
    </div>
    <div v-if="labelFilter" class="active-host-filter" role="group" aria-label="Active marker filter">
      <button class="active-host-label" @click="viewMenu = true"><Icon name="layers" :size="13" /><span>Mark: {{ labelFilter }}</span></button>
      <button class="icon-btn" aria-label="Clear marker filter" title="Show all" @click="labelFilter = null"><Icon name="close" :size="13" /></button>
    </div>
    <div class="quick-filter" role="tablist" aria-label="Filter threads">
      <button role="tab" :aria-selected="quickTab === 'all'" :class="{ chosen: quickTab === 'all' }" @click="quickTab = 'all'">
        All<span v-if="threads.length" class="qf-count">{{ threads.length }}</span>
      </button>
      <button role="tab" :aria-selected="quickTab === 'active'" :class="{ chosen: quickTab === 'active' }" @click="quickTab = 'active'">
        Active<span v-if="activeCount" class="qf-count">{{ activeCount }}</span>
      </button>
      <button v-if="markedCount || quickTab === 'marked'" role="tab" :aria-selected="quickTab === 'marked'" :class="{ chosen: quickTab === 'marked' }" @click="quickTab = 'marked'">
        Marked<span v-if="markedCount" class="qf-count">{{ markedCount }}</span>
      </button>
    </div>
    <div v-if="viewMenu" class="view-menu">
      <div class="segmented segmented-sm" role="radiogroup" aria-label="Group threads">
        <button role="radio" :aria-checked="groupMode === 'folders'" :class="{ chosen: groupMode === 'folders' }" @click="groupMode = 'folders'">Folders</button>
        <button role="radio" :aria-checked="groupMode === 'status'" :class="{ chosen: groupMode === 'status' }" @click="groupMode = 'status'">Status</button>
      </div>
      <label v-if="groupMode === 'folders'" class="host-filter">
        <input v-model="separateScheduled" type="checkbox" /> Separate scheduled
      </label>
      <div v-if="availableLabels.length" class="host-filter" role="radiogroup" aria-label="Filter by marker">
        <button role="radio" :aria-checked="!labelFilter" :class="{ chosen: !labelFilter }" @click="labelFilter = null">All marks</button>
        <button v-for="name in availableLabels" :key="name" role="radio" :aria-checked="labelFilter === name" :class="{ chosen: labelFilter === name }" @click="filterLabel(name)">
          <span class="label-dot" :class="'lc-' + markerColor(name)"></span><span class="truncate">{{ name }}</span>
        </button>
      </div>
    </div>
    <button v-if="scheduleAlerts" class="side-row attention" aria-live="polite" @click="emit('schedules')">⏰ {{ scheduleAlerts }} paused · Review schedules</button>
    <nav aria-label="Bot threads" @scroll.passive="dismissPreview">
      <div
        v-for="group in groups"
        :key="group.key"
        class="bot-group"
        :class="{
          'is-drop-target': dropTargetKey === group.key,
          'is-folder-dragging': !!group.folder && dragFolderId === group.folder.id,
          'is-drop-before': !!group.folder && folderDropTarget?.id === group.folder.id && folderDropTarget.position === 'before',
          'is-drop-after': !!group.folder && folderDropTarget?.id === group.folder.id && folderDropTarget.position === 'after',
        }"
        @dragover="onGroupDragOver($event, group)"
        @dragleave="onGroupDragLeave($event, group)"
        @drop="onGroupDrop($event, group)"
      >
        <div
          class="bot-group-head"
          :class="{
            'is-collapsed': isCollapsed(group.key),
            'is-folder': group.kind === 'folder',
          }"
          :draggable="!!group.folder"
          @dragstart="group.folder && onFolderDragStart($event, group.folder)"
          @dragend="onFolderDragEnd"
          @contextmenu.prevent="group.folder && openFolderMenu(group.folder, $event)"
        >
          <button
            type="button"
            class="bot-group-toggle"
            :aria-expanded="!isCollapsed(group.key)"
            @click="toggleGroup(group.key)"
          >
            <Icon name="chevron" :size="12" class="group-chevron" />
            <Icon v-if="group.kind === 'folder'" name="folder" :size="13" class="group-icon" />
            <span v-else-if="group.kind === 'scheduled'" class="group-emoji" aria-hidden="true">⏰</span>
            <span class="group-name truncate">{{ group.label }}</span>
            <span class="group-count">{{ group.items.length }}</span>
            <span
              v-if="isCollapsed(group.key) && group.status !== 'done'"
              class="status-dot group-dot"
              :class="'is-' + dot(group.status)"
              :title="statusLabels[group.status]"
            ></span>
          </button>
          <template v-if="group.folder">
            <button
              type="button"
              class="group-action"
              :aria-label="'New thread in ' + group.folder.name"
              title="New thread here"
              :disabled="busy"
              @click.stop="expandGroup(group.key); emit('new', group.folder.id)"
            >
              <Icon name="plus" :size="13" />
            </button>
            <button
              type="button"
              class="group-action"
              :aria-label="'Actions for folder ' + group.folder.name"
              title="Folder actions"
              aria-haspopup="menu"
              @click.stop="openFolderMenu(group.folder, $event)"
            >
              <Icon name="more" :size="14" />
            </button>
          </template>
        </div>
        <template v-if="!isCollapsed(group.key)">
          <div
            v-for="row in group.items"
            :key="row.thread.workspaceId"
            class="bot-row"
            :class="{
              chosen: threadId === row.thread.workspaceId,
              unread: row.unread,
              'in-folder': group.kind === 'folder',
              'is-dragging': dragThreadId === row.thread.workspaceId,
            }"
            draggable="true"
            @dragstart="onDragStart($event, row.thread)"
            @dragend="onDragEnd"
            @contextmenu.prevent="openMenu(row.thread, $event)"
            @pointerenter="startPreview($event, row)"
            @pointerleave="leavePreview"
          >
            <button class="bot-open" :aria-label="row.thread.title" :title="fullTime.format(time(row))" @click="open(row.thread)">
              <span class="session-dot"><span v-if="row.status !== 'done'" class="status-dot" :class="'is-' + dot(row.status)" :title="statusLabels[row.status]"></span></span>
              <span class="session-title">
                <Icon v-if="row.thread.pinned" name="pin" :size="11" class="pin-mark" />
                <span v-if="row.thread.scheduleId && group.kind !== 'scheduled'" title="Dedicated schedule thread">⏰ </span>{{ row.thread.title }}
              </span>
            </button>
            <button
              v-if="row.thread.labels?.[0]"
              type="button"
              class="thread-label ws-label-pill"
              :class="'lc-' + markerColor(row.thread.labels[0])"
              :title="'Filter by ' + row.thread.labels[0]"
              @click="filterLabel(row.thread.labels[0])"
            >
              <span class="label-dot"></span><span class="truncate">{{ row.thread.labels[0] }}</span>
            </button>
            <span
              v-if="group.kind === 'pinned' && row.thread.folderId && folderMap.get(row.thread.folderId)"
              class="pinned-folder truncate"
              :title="'Folder: ' + folderMap.get(row.thread.folderId)!.name"
            >{{ folderMap.get(row.thread.folderId)!.name }}</span>
            <span v-if="row.dispatches" class="badge" :class="{ attention: row.attention }" title="Active dispatches">{{ row.attention ? '!' : '↗' }} {{ row.dispatches }}</span>
            <span class="session-age" :title="fullTime.format(time(row))">{{ relativeAge(time(row), now) }}</span>
            <button class="row-quick-archive" :aria-label="'Archive ' + row.thread.title" title="Archive thread" :disabled="busy" @click="remove([row.thread], 'archive')"><Icon name="archive" :size="14" /></button>
            <button class="row-more" :aria-label="'Actions for ' + row.thread.title" title="Thread actions" aria-haspopup="menu" @click="openMenu(row.thread, $event)"><Icon name="more" :size="16" /></button>
          </div>
          <p v-if="group.kind === 'folder' && !group.items.length" class="folder-empty">Drag threads here or click +</p>
        </template>
      </div>
      <div v-if="!groups.length" class="list-empty">{{ threads.length ? 'No threads match.' : 'No threads yet.' }}</div>
    </nav>
    <button class="side-row" :disabled="loading" :aria-expanded="!!archived" @click="archived ? closeArchived() : loadArchived(0, '')">
      <Icon name="archive" :size="15" />Archived
    </button>
    <section v-if="archived" class="archive-drawer">
      <label class="side-row side-search"><Icon name="search" :size="15" />
        <input v-model="archiveQuery" type="search" placeholder="Search archived threads…" aria-label="Search archived threads" />
      </label>
      <p v-if="!archived.length" class="row-sub">{{ archiveQuery.trim() ? 'No archived threads match.' : 'No archived threads' }}</p>
      <div v-for="t in archived" :key="t.workspaceId" class="archive-row">
        <span class="session-title" :title="t.title">{{ t.title }}</span>
        <span v-if="t.archivedAt" class="session-age" :title="fullTime.format(t.archivedAt)">{{ relativeAge(t.archivedAt, now) }}</span>
        <button class="btn btn-sm btn-outline" :disabled="busy" @click="restore(t)">Restore</button>
      </div>
      <button v-if="offset !== null" class="btn btn-sm" :disabled="loading" @click="loadArchived(offset, loadedArchiveQuery)">More</button>
    </section>
  </section>
  <Teleport to="body">
    <div v-if="card && preview?.latest" class="thread-card" :style="{ top: card.top + 'px', left: card.left + 'px' }" role="group" aria-label="Thread preview"
      @pointerenter="holdPreview" @pointerleave="leavePreview">
      <p class="thread-card-title">{{ preview.thread.title }}</p>
      <ResultPreview :agent="preview.latest" />
    </div>
    <BotThreadMenu v-if="menu && menuRow" :key="`${menu.workspaceId}:${menu.x}:${menu.y}`" :at="menu" :thread="menuRow.thread" :folders="folders"
      :host-labels="definitions" :unread="menuRow.unread" :has-agent="!!threadAgent(menuRow.thread)" :auto-title-ready="!!autoTitle"
      @close="menu = null" @pick="pick" @move="moveThread" @mark="setMarker" />
    <BotFolderMenu v-if="folderMenu" :key="`${folderMenu.folder.id}:${folderMenu.x}:${folderMenu.y}`" :at="folderMenu"
      :folder="folderMenu.folder"
      :can-move-up="folders.findIndex(f => f.id === folderMenu!.folder.id) > 0"
      :can-move-down="(() => { const idx = folders.findIndex(f => f.id === folderMenu!.folder.id); return idx >= 0 && idx < folders.length - 1; })()"
      @close="folderMenu = null" @pick="pickFolderAction" />
    <BotFolderDialog v-if="folderDialog" :folder="folderDialog.folder" :busy="busy" @close="folderDialog = null" @save="saveFolder" />
    <RenameThread v-if="renaming" :thread="renaming" :busy="busy" :auto-title-ready="!!autoTitle && !!threadAgent(renaming)"
      @auto-title="pick('auto-title', renaming)" @close="renaming = null" @save="rename" />
    <ForkBotThread v-if="forking" :thread="forking.thread" :item-count="forking.context.itemCount" :busy="busy"
      @close="forking = null" @submit="submitFork" />
    <BotBoundSchedules v-if="removal" :title="removal.title" :operation="removal.operation" :bound="bound(removal.ids)" :busy="busy"
      :targets="threads.filter(t => !removal!.ids.has(t.workspaceId))" @close="removal = null" @confirm="performRemoval(removal!, $event)" />
  </Teleport>
</template>

<style scoped>
.bot-threads { display: flex; flex-direction: column; flex: 1; min-height: 0; padding-bottom: 8px; }
.bot-threads > header, .search-tools, .bot-row, .archive-row, .bot-open, .bot-group-head, .bot-group-toggle, .quick-filter, .thread-label { display: flex; align-items: center; gap: 4px; }
.bot-threads > header { min-height: 40px; padding-inline: 8px 2px; font-size: 15px; }
.bot-hint { align-items: center; gap: 8px; padding-top: 16px; }
.search-tools { padding: 0 4px 4px 0; }
.search-tools label, .bot-open { flex: 1; min-width: 0; }
.quick-filter { padding: 0 4px 6px; border-bottom: 1px solid var(--border); margin-bottom: 4px; gap: 4px; }
.quick-filter button {
  flex: 1; display: inline-flex; align-items: center; justify-content: center; gap: 5px;
  min-height: 26px; padding: 2px 8px; border-radius: 7px; font-size: 12px; font-weight: 500;
  color: var(--fg-muted); background: transparent; transition: background 0.12s, color 0.12s;
}
.quick-filter button:hover { background: var(--hover); color: var(--fg); }
.quick-filter button.chosen { background: var(--selected); color: var(--fg); font-weight: 600; }
.qf-count { font-size: 11px; color: var(--fg-muted); font-variant-numeric: tabular-nums; }
.view-menu { max-height: 40%; overflow: auto; grid-template-columns: minmax(0, 1fr); }
.view-menu button { max-width: 100%; }
.view-menu input { width: auto; }
.segmented button { flex: 1; }
.truncate { white-space: nowrap; text-overflow: ellipsis; overflow: hidden; }
nav { flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; }

.bot-group {
  border-radius: 8px;
  transition: background 0.12s, box-shadow 0.12s;
}
.bot-group.is-drop-target {
  background: var(--accent-soft);
  box-shadow: inset 0 0 0 1.5px var(--accent);
}
.bot-group.is-folder-dragging { opacity: 0.45; }
.bot-group.is-drop-before { box-shadow: inset 0 2px 0 0 var(--accent); }
.bot-group.is-drop-after { box-shadow: inset 0 -2px 0 0 var(--accent); }
.bot-group-head {
  position: relative; margin: 6px 0 2px; padding: 0 4px; border-radius: 7px; min-height: 26px;
  transition: background 0.12s;
}
.bot-group:first-child .bot-group-head { margin-top: 2px; }
.pinned-folder {
  max-width: 72px; padding: 1px 6px; border-radius: 999px;
  font-size: 10.5px; color: var(--fg-muted); background: var(--surface-2);
}
.thread-label {
  position: relative; max-width: 28%; min-width: 0; margin: 0;
  background: color-mix(in srgb, var(--label-color) 12%, transparent);
  color: color-mix(in srgb, var(--label-color) 32%, var(--fg));
}
.thread-label:hover { background: color-mix(in srgb, var(--label-color) 22%, transparent); }
.label-dot { width: 7px; height: 7px; }
.bot-group-toggle {
  flex: 1; min-width: 0; padding: 4px; text-align: left; gap: 5px;
  font-size: 12px; font-weight: 600; color: var(--fg-muted); border-radius: 6px;
}
.bot-group-head.is-folder .bot-group-toggle { color: var(--fg); font-weight: 550; }
.bot-group-toggle:hover { color: var(--fg); }
.group-chevron { flex: none; transition: transform 0.14s ease; transform: rotate(90deg); opacity: 0.7; }
.bot-group-head.is-collapsed .group-chevron { transform: rotate(0deg); }
.group-icon { flex: none; color: var(--fg-muted); }
.group-emoji { flex: none; font-size: 12px; line-height: 1; }
.group-name { min-width: 0; }
.group-count { flex: none; font-size: 11px; font-weight: 500; color: var(--fg-muted); font-variant-numeric: tabular-nums; }
.group-dot { flex: none; margin-left: 2px; }
.group-action {
  flex: none; display: inline-flex; align-items: center; justify-content: center;
  width: 22px; height: 22px; border-radius: 5px; color: var(--fg-muted); opacity: 0;
  transition: opacity 0.12s, background 0.12s, color 0.12s;
}
.group-action:hover { background: var(--hover); color: var(--fg); }
.bot-group-head:is(:hover, :focus-within) .group-action { opacity: 1; }
.folder-empty { margin: 0; padding: 3px 8px 6px 26px; font-size: 11.5px; color: var(--fg-muted); opacity: 0.8; }

.bot-row, .archive-row { position: relative; min-height: 32px; padding: 0 8px 0 6px; margin-bottom: 2px; border-radius: 8px; gap: 6px; }
.bot-row.in-folder { padding-left: 16px; }
.bot-row.is-dragging { opacity: 0.45; }
.bot-open { align-self: stretch; text-align: left; gap: 6px; }
.bot-open::after { content: ''; position: absolute; inset: 0; border-radius: 8px; }
.bot-row.chosen { background: var(--selected); }
.bot-row.unread .session-title { font-weight: 600; }
.bot-row:is(.chosen, .unread, :hover) .session-title { color: var(--fg); }
.badge { padding-inline: 5px; white-space: nowrap; }
.attention { color: var(--warn); }
.archive-drawer { max-height: 45%; overflow: auto; border-top: 1px solid var(--border); }
.archive-row { padding-block: 4px; }
.archive-drawer > p { margin: 0; padding: 8px 8px 4px; font-size: 12px; color: var(--fg-muted); }

@media (min-width: 761px) and (hover: hover) and (pointer: fine) {
  .bot-row:hover:not(.chosen) { background: var(--hover); }
  .bot-group-head:hover { background: var(--hover); }
  .bot-row .session-age { min-width: 48px; }
  .bot-row:is(:hover, :has(.row-more:focus-visible, .row-quick-archive:focus-visible)) .session-age:has(~ .row-more) { visibility: hidden; }
  .bot-row:hover :is(.row-more, .row-quick-archive) { opacity: 1; }
}
@media (max-width: 760px), (hover: none), (pointer: coarse) {
  .bot-row { min-height: 44px; }
  .bot-row:has(.row-more) { padding-right: 44px; }
  .bot-row .row-more { opacity: 0.7; width: 36px; height: 36px; }
  .row-quick-archive { display: none; }
  .group-action { opacity: 0.75; width: 30px; height: 30px; }
  .side-tool { width: 36px; height: 36px; }
}
</style>
