<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, watch } from "vue";
import type { AgentConfigOptions, AgentSummary, ArchivedWorkspaceSummary, HostState, ProviderOption, WorkspaceSummary } from "../shared/wire.ts";
import Icon from "./Icon.vue";
import ModelPicker from "./ModelPicker.vue";
import { agentPath, type Api } from "./use-api.ts";
import { useDialog } from "./use-dialog.ts";
import { useMessageSearch, type MessageSearchScope } from "./use-message-search.ts";

export interface CommandAction {
  id: string;
  label: string;
  sub?: string;
  icon: string;
  shortcut?: string;
  run?: () => void;
  children?: CommandAction[];
  page?: "models" | "prompts" | "files" | "sessions" | "messages";
}
interface PickerContext {
  provider: string;
  current: string | null;
  hostPath: string;
  options?: AgentConfigOptions;
  catalog?: ProviderOption[];
  pendingProvider?: ProviderOption;
  select: (provider: ProviderOption, id: string) => void;
}
const props = defineProps<{
  workspaces: WorkspaceSummary[];
  agents: AgentSummary[];
  recent: AgentSummary[];
  startRecent: boolean;
  hosts: HostState[];
  activeAgent: AgentSummary | null;
  actions: CommandAction[];
  picker?: PickerContext;
  api: Api;
}>();
const emit = defineEmits<{
  close: [];
  selectWorkspace: [key: string];
  selectAgent: [key: string];
  jump: [key: string, seq: number, epoch: string];
  openFile: [path: string];
  restoreArchived: [hostId: string, workspaceId: string];
  reopen: [item: ArchivedWorkspaceSummary];
}>();

type Mode = "prompts" | "workspaces" | "sessions" | "messages" | "files" | "actions";
const sheet = ref<HTMLElement | null>(null), input = ref<HTMLInputElement | null>(null), list = ref<HTMLElement | null>(null);
const mode = ref<Mode>(props.startRecent ? "sessions" : "workspaces");
const messageScope = ref<MessageSearchScope>("active");
const query = ref(""), index = ref(0);
const parent = ref<{ id: string; title: string; query: string; index: number; top: number }>();
const submenu = computed(() => props.actions.find(a => a.id === parent.value?.id));
const models = computed(() => submenu.value?.page === "models" && props.picker);
const workspaces = computed(() => new Map(props.workspaces.map(w => [w.key, w])));
const hostLabels = computed(() => new Map(props.hosts.map(h => [h.id, h.label])));
const host = (id: string) => hostLabels.value.get(id) ?? id;
const connected = computed(() => props.hosts.filter(h => h.state === "connected"));
const tabs: { id: Mode; label: string }[] = [
  { id: "workspaces", label: "Workspaces" }, { id: "sessions", label: "Sessions" },
  { id: "messages", label: "Messages" }, { id: "files", label: "Files" }, { id: "actions", label: "Actions" },
];
const hints: Record<Mode, string> = {
  prompts: "Jump to prompt…", workspaces: "Jump to workspace or archived session…", sessions: "Search sessions across hosts…",
  messages: "Search message text · Enter to start", files: "Search files in current workspace…", actions: "Run an action…",
};
function finish(fn: () => void) { emit("close"); fn(); }
function goBack() {
  const saved = parent.value;
  if (!saved) { emit("close"); return; }
  parent.value = undefined;
  mode.value = "actions";
  query.value = saved.query;
  index.value = saved.index;
  void nextTick(() => { input.value?.focus(); if (list.value) list.value.scrollTop = saved.top; });
}
useDialog(sheet, goBack, { initialFocus: () => input.value });
function enter(action: CommandAction) {
  if (!action.children && !action.page) { if (action.run) finish(action.run); return; }
  parent.value = { id: action.id, title: action.label, query: query.value, index: index.value, top: list.value?.scrollTop ?? 0 };
  query.value = "";
  if (action.page && action.page !== "models") mode.value = action.page;
  resetIndex();
  if (!models.value) input.value?.focus();
}
function resetIndex() { index.value = 0; if (list.value) list.value.scrollTop = 0; }
watch([mode, messageScope, query], resetIndex, { flush: "sync" });
function tab(id: Mode) {
  // Messages are opt-in; never reuse their text in live archive or file queries.
  if (id !== mode.value && (mode.value === "messages" || id === "messages")) query.value = "";
  mode.value = id;
  input.value?.focus();
}

const promptIndex = shallowRef<import("../shared/wire.ts").PromptIndex>();
watch([mode, () => props.activeAgent?.key], async ([page], _, cleanup) => {
  promptIndex.value = undefined;
  const a = props.activeAgent;
  if (!a || page !== "prompts") return;
  let live = true;
  cleanup(() => { live = false; });
  try {
    const index = await props.api(agentPath(a) + "/timeline/prompts");
    if (live) promptIndex.value = index;
  } catch { if (live) failures.value++; }
});
const files = shallowRef<string[]>([]), archived = shallowRef<ArchivedWorkspaceSummary[]>([]);
const loading = ref(false), failures = ref(0);
// Ignore late responses, including ones that arrive during the next debounce window.
watch([mode, query, () => props.activeAgent?.key], ([page, raw], _, cleanup) => {
  files.value = []; archived.value = []; failures.value = 0; loading.value = false;
  const q = raw.trim(), a = props.activeAgent;
  const sessions = page === "sessions";
  if (page === "files" ? !a : ((!sessions && page !== "workspaces") || q.length < 2 || q.length > 200)) return;
  let live = true;
  loading.value = true;
  const timer = setTimeout(async () => {
    if (page === "files" && a) {
      try {
        const data = await props.api(`/hosts/${encodeURIComponent(a.hostId)}/fs/search?cwd=${encodeURIComponent(a.cwd)}&q=${encodeURIComponent(q)}&limit=40`);
        if (live) files.value = data.files ?? [];
      } catch { if (live) failures.value++; }
    } else {
      const path = sessions ? "archived-agents" : "archived-workspaces";
      const hosts = connected.value.filter(h => !sessions || h.archivedAgentsFilter);
      const responses = await Promise.allSettled(hosts.map(h => props.api(`/hosts/${encodeURIComponent(h.id)}/${path}?q=${encodeURIComponent(q)}`)));
      if (!live) return;
      const items: ArchivedWorkspaceSummary[] = [];
      for (const r of responses) {
        if (r.status === "fulfilled" && Array.isArray(r.value)) items.push(...r.value);
        else failures.value++;
      }
      archived.value = items.sort((a, b) => Date.parse(b.archivedAt) - Date.parse(a.archivedAt));
    }
    if (live) loading.value = false;
  }, page === "files" ? 120 : 250);
  cleanup(() => { live = false; clearTimeout(timer); });
});
const messages = useMessageSearch(
  () => (mode.value === "messages" ? query.value.trim() : ""),
  () => messageScope.value,
  () => props.agents,
  () => connected.value,
  props.api,
);
interface Row { key: string; icon: string; title: string; sub: string; badge?: string; shortcut?: string; run: () => void }
const context = (a: AgentSummary) => {
  const w = workspaces.value.get(`${a.hostId}:${a.workspaceId}`);
  return [host(a.hostId), a.project, w?.name, w?.branch, a.provider].filter(Boolean).join(" · ");
};
const results = computed<Row[]>(() => {
  const tokens = query.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const matches = (text: string) => tokens.every(t => text.toLowerCase().includes(t));
  if (mode.value === "prompts") {
    const a = props.activeAgent, data = promptIndex.value;
    if (!a || !data) return [];
    return data.prompts.filter(p => matches(p.preview)).slice(-100).reverse().map(p => ({
      key: "prompt:" + p.seq, icon: "chat", title: p.preview || "Prompt", badge: "#" + p.seq, sub: a.title ?? a.project,
      run: () => finish(() => emit("jump", a.key, p.seq, data.epoch)),
    }));
  }
  if (mode.value === "messages") {
    const rows: Row[] = messages.matches.value.map(hit => {
      const roleLabel = hit.role === "assistant" ? "reply" : "you";
      if (hit.kind === "active") {
        const a = hit.agent;
        return {
          key: `hit:${a.key}:${hit.seq}`, title: a.title || a.project, sub: context(a), icon: "chat",
          badge: `${roleLabel} #${hit.seq}`, run: () => finish(() => emit("jump", a.key, hit.seq, hit.epoch)),
        };
      }
      const a = hit.archived;
      const workspaceId = a.workspaceId;
      const reopen = !!workspaceId && workspaces.value.has(`${a.hostId}:${workspaceId}`);
      const canReopen = reopen && !!a.resumable;
      const canRestore = !reopen && !!workspaceId;
      const actionLabel = canReopen ? "reopen" : canRestore ? "restore workspace" : "archived";
      return {
        key: `arch-hit:${a.hostId}:${a.id}:${hit.seq}`, title: a.name, icon: "archive",
        sub: [host(a.hostId), a.project, a.provider, "archived"].filter(Boolean).join(" · "),
        badge: `${roleLabel} #${hit.seq} · ${actionLabel}`,
        run: () => {
          if (canReopen) finish(() => emit("reopen", a));
          else if (canRestore) finish(() => emit("restoreArchived", a.hostId, workspaceId!));
        },
      };
    });
    const canStart = messageScope.value === "active"
      ? messages.activeCount.value > 0
      : messages.archivedHostsCount.value > 0;
    if (tokens.length && !messages.busy.value && messages.more.value && canStart) {
      const remaining = messages.total.value - messages.scanned.value;
      const remainingLabel = `${remaining}${messages.hasMorePages.value ? "+" : ""}`;
      const title = messages.cancelled.value && messages.scanned.value > 0
        ? `Resume search (${remainingLabel} remaining)`
        : messageScope.value === "active"
          ? `Search all ${messages.activeCount.value} active ${messages.activeCount.value === 1 ? "session" : "sessions"}`
          : "Search all archived sessions";
      const sub = messageScope.value === "archived"
        ? "Expensive scan across all archived history (newest first) · 3 at a time · cancel anytime"
        : "Expensive scan across connected hosts · 3 at a time · cancel anytime";
      rows.push({ key: "search", icon: "search", title, sub, run: () => void messages.search() });
    }
    return rows;
  }
  if (mode.value === "files") return files.value.map(f => ({
    key: "file:" + f, icon: "file", title: f.split("/").pop() || f, sub: f, run: () => finish(() => emit("openFile", f)),
  }));
  if (mode.value === "actions") {
    const items = submenu.value?.children ?? props.actions;
    return items.filter(a => matches(`${a.label} ${a.sub ?? ""}`)).map(a => ({
      key: "act:" + a.id, title: a.label, sub: a.sub ?? "", icon: a.icon, shortcut: a.shortcut,
      badge: a.children || a.page ? "›" : undefined, run: () => enter(a),
    }));
  }
  const sessions = mode.value === "sessions";
  const rows: Row[] = [];
  if (sessions) {
    const recent = new Set(props.recent.map(a => a.key));
    for (const a of [...props.recent, ...props.agents.filter(a => !recent.has(a.key))]) {
      const sub = context(a);
      if (!matches(`${a.title ?? ""} ${sub} ${a.cwd}`)) continue;
      rows.push({ key: a.key, title: a.title || a.project, sub, icon: recent.has(a.key) ? "clock" : "chat",
        badge: a.state.replace("_", " "), run: () => finish(() => emit("selectAgent", a.key)) });
      if (rows.length === 60) break;
    }
  } else {
    for (const w of props.workspaces) {
      if (!matches(`${w.name} ${w.project} ${w.branch ?? ""} ${(w.labels ?? []).join(" ")} ${host(w.hostId)} ${w.directory}`)) continue;
      rows.push({ key: w.key, title: w.name, icon: "chat", sub: [w.project, w.branch, host(w.hostId)].filter(Boolean).join(" · "),
        badge: w.state === "done" ? undefined : w.state.replace("_", " "), run: () => finish(() => emit("selectWorkspace", w.key)) });
      if (rows.length === 60) break;
    }
  }
  for (const a of archived.value) {
    if (!a.workspaceId) continue;
    const workspaceId = a.workspaceId;
    const reopen = sessions && workspaces.value.has(`${a.hostId}:${workspaceId}`);
    if (reopen && !a.resumable) continue;
    rows.push({ key: `arch:${a.hostId}:${a.id}`, title: a.name, icon: "archive",
      sub: [host(a.hostId), a.project, a.branch, "archived"].filter(Boolean).join(" · "), badge: reopen ? "reopen" : "restore workspace",
      run: () => finish(() => reopen ? emit("reopen", a) : emit("restoreArchived", a.hostId, workspaceId)) });
  }
  return rows;
});
watch(() => results.value.length, count => { if (index.value >= count) index.value = Math.max(0, count - 1); });
function onKey(event: KeyboardEvent) {
  if (models.value || event.isComposing || event.defaultPrevented) return;
  if (event.key === "Backspace" && !query.value && parent.value) { event.preventDefault(); goBack(); return; }
  if (event.key === "Tab" && !parent.value) {
    event.preventDefault();
    const enabled = tabs.filter(t => t.id !== "files" || props.activeAgent);
    const i = enabled.findIndex(t => t.id === mode.value);
    tab(enabled[(i + (event.shiftKey ? -1 : 1) + enabled.length) % enabled.length]!.id);
  } else if ((event.key === "ArrowDown" || event.key === "ArrowUp") && results.value.length) {
    event.preventDefault();
    index.value = (index.value + (event.key === "ArrowDown" ? 1 : -1) + results.value.length) % results.value.length;
    void nextTick(() => list.value?.querySelector(".active")?.scrollIntoView({ block: "nearest" }));
  } else if (event.key === "Enter" && event.target === input.value) {
    event.preventDefault(); results.value[index.value]?.run();
  }
}
</script>
<template>
  <div class="overlay cc-overlay" @mousedown.self="emit('close')">
    <section ref="sheet" class="sheet cc-sheet" role="dialog" aria-modal="true" aria-label="Command center" tabindex="-1" @keydown="onKey">
      <ModelPicker v-if="models" embedded :provider="models.provider" :pending-provider="models.pendingProvider" :current="models.current"
        :options="models.options" :catalog="models.catalog" :host-path="models.hostPath" :api="api" @close="goBack"
        @select="(provider, id) => { if (models) models.select(provider, id); emit('close'); }" />
      <template v-else>
        <div class="cc-input-row">
          <button v-if="parent" class="icon-btn" aria-label="Back to actions" @click="goBack"><Icon name="back" :size="16" /></button>
          <Icon v-else name="search" :size="16" class="cc-search-icon" />
          <input ref="input" v-model="query" type="search" class="cc-input" maxlength="200" :placeholder="parent?.title ?? hints[mode]" aria-label="Command center search" />
          <kbd class="cc-kbd">Esc</kbd>
        </div>
        <div v-if="!parent" class="cc-tabs" role="tablist">
          <button v-for="t in tabs" :key="t.id" type="button" role="tab" class="cc-tab" :class="{ chosen: mode === t.id }"
            :aria-selected="mode === t.id" :disabled="t.id === 'files' && !activeAgent" @click="tab(t.id)">{{ t.label }}</button>
        </div>
        <div v-if="mode === 'messages'" class="cc-msg-bar">
          <div class="segmented segmented-sm" role="radiogroup" aria-label="Message search scope">
            <button type="button" role="radio" :aria-checked="messageScope === 'active'" :class="{ chosen: messageScope === 'active' }"
              @click="messageScope = 'active'; input?.focus()">Active</button>
            <button type="button" role="radio" :aria-checked="messageScope === 'archived'" :class="{ chosen: messageScope === 'archived' }"
              :disabled="!messages.archivedHostsCount.value"
              :title="messages.archivedHostsCount.value ? 'Search archived sessions' : 'No connected host supports archived session search'"
              @click="messageScope = 'archived'; input?.focus()">Archived</button>
          </div>
          <small class="cc-msg-status" role="status">{{ messages.status.value }}</small>
          <button v-if="messages.busy.value" type="button" class="btn btn-sm cc-stop" @click="messages.cancel()">Stop</button>
        </div>
        <small v-if="failures" class="cc-status" role="status">Some results could not be loaded.</small>
        <div ref="list" class="cc-list" role="listbox">
          <p v-if="!results.length && mode !== 'messages'" class="cc-empty">{{ loading || (mode === 'prompts' && !promptIndex && !failures) ? 'Searching…' : 'No matches.' }}</p>
          <button v-for="(item, i) in results" :key="item.key" type="button" role="option" class="cc-item" :class="{ active: i === index }"
            :aria-selected="i === index" @click="item.run()" @pointermove="index = i">
            <Icon :name="item.icon" :size="15" class="cc-item-icon" />
            <span class="cc-item-body"><span class="cc-item-title">{{ item.title }}</span><span v-if="item.sub" class="cc-item-sub">{{ item.sub }}</span></span>
            <span v-if="item.badge" class="cc-badge">{{ item.badge }}</span><kbd v-if="item.shortcut" class="cc-kbd">{{ item.shortcut }}</kbd>
          </button>
        </div>
      </template>
    </section>
  </div>
</template>
<style scoped>
.cc-tabs { overflow-x: auto; flex-shrink: 0; }
.cc-status { padding: 8px 14px; color: var(--fg-muted); }
.cc-msg-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 12px;
  border-bottom: 1px solid var(--border);
  flex-wrap: wrap;
}
.cc-msg-status {
  flex: 1;
  min-width: 140px;
  color: var(--fg-muted);
}
.cc-stop { flex-shrink: 0; }
</style>
