<script setup lang="ts">
import { computed, nextTick, onUnmounted, provide, ref, shallowRef, watch } from "vue";
import type { AgentBackgroundWorkItem, AgentSummary, BotDispatch, BotLaunch, BotMessage, BotSchedule, BotState, BotThread, Change, HostState, RewindMode } from "../shared/wire.ts";
import BotDispatchedPanel from "./BotDispatchedPanel.vue";
import BotKnowledgePanel from "./BotKnowledgePanel.vue";
import BotOnboarding from "./BotOnboarding.vue";
import { scheduleAlert } from "../shared/wire.ts";
import BotSchedulesPanel from "./BotSchedulesPanel.vue";
import BotThreadList from "./BotThreadList.vue";
import ChatHeader from "./ChatHeader.vue";
import ComposerDock from "./ComposerDock.vue";
import ConversationView from "./ConversationView.vue";
import Icon from "./Icon.vue";
import { confirmAction } from "./confirm.ts";
import { openStream } from "./event-stream.ts";
import { loadMarkstream } from "./markstream-loader.ts";
import { TIMELINE_CONTEXT, parseFileLink, type TimelineContext } from "./timeline-display.ts";
import { agentPath, type Api } from "./use-api.ts";
import type { Composer } from "./use-composer.ts";
import { useWorkspaceTabs } from "./use-workspace-tabs.ts";

const props = defineProps<{
  api: Api; busy: boolean; action: (fn: () => Promise<void>) => Promise<void>;
  hosts: HostState[]; composer: Composer; suggestionsReady: boolean; visible: boolean; isCompact: boolean;
  onAddToChat: (key: string, text: string) => void; onSendToChat: (key: string, text: string) => void;
}>();
const emit = defineEmits<{
  open: [key: string];
  view: [agent: AgentSummary | null]; ready: [key: string | null]; back: []; error: [message: string]; unauthorized: [];
  timelineClick: [event: MouseEvent]; renameAgent: [a: AgentSummary]; closeAgent: [a: AgentSummary]; agentMenu: [a: AgentSummary, event: MouseEvent];
}>();
const link = defineModel<string | null>("link", { required: true });
const state = shallowRef<BotState>();
const config = computed(() => state.value?.config);
const host = computed(() => props.hosts.find(h => h.id === config.value?.hostId));
const settings = ref(false), live = ref(false);
const threadId = ref<string | null>(null), agentKey = ref<string | null>(null);
const dock = ref<InstanceType<typeof ComposerDock> | null>(null);
const conversation = ref<InstanceType<typeof ConversationView> | null>(null);
const knowledge = ref<InstanceType<typeof BotKnowledgePanel> | null>(null);
const tabs = useWorkspaceTabs(computed(() => threadId.value ?? ""), matchMedia("(max-width: 760px)"));
const footerModel = shallowRef<{ key: string; modelId?: string | null; label: string } | null>(null);
const backgroundWork = shallowRef<AgentBackgroundWorkItem[]>([]);

function collection<T>(key: (item: T) => string) {
  const map = new Map<string, T>();
  const list = shallowRef<T[]>([]);
  let generation = "", seq = -1;
  return {
    list,
    cursor: (prefix = "") => `${prefix}generation=${encodeURIComponent(generation)}&${prefix}since=${seq}`,
    apply(data: { generation: string; seq: number; snapshot?: T[]; changes?: Change<T>[] }) {
      if (data.snapshot) {
        map.clear();
        for (const item of data.snapshot) map.set(key(item), item);
      }
      for (const change of data.changes ?? []) {
        if (change.value) map.set(change.key, change.value);
        else map.delete(change.key);
      }
      generation = data.generation;
      seq = data.seq;
      list.value = [...map.values()];
    },
  };
}
const threads = collection<BotThread>(t => t.workspaceId);
const agents = collection<AgentSummary>(a => a.key);
const dispatches = collection<BotDispatch>(d => d.id);
const schedules = collection<BotSchedule>(s => s.id);
const alerts = computed(() => schedules.list.value.filter(scheduleAlert));
const stream = openStream({
  url: () => `/api/bot/stream?${threads.cursor("t")}&${agents.cursor()}&${dispatches.cursor("d")}&${schedules.cursor("s")}`,
  onState(status) {
    live.value = status === "live";
    if (status === "unauthorized") emit("unauthorized");
  },
  onMessage(raw) {
    const data = raw as BotMessage;
    if (data.type === "state") state.value = data.state;
    else if (data.type === "threads") threads.apply(data);
    else if (data.type === "dispatches") dispatches.apply(data);
    else if (data.type === "schedules") schedules.apply(data);
    else agents.apply(data);
  },
});
const thread = computed(() => threads.list.value.find(t => t.workspaceId === threadId.value));
const waitingDispatches = computed(() => dispatches.list.value.filter(d => d.notifyOnFinish !== false && d.callbackStatus !== "detached"
  && !d.settledAt && (d.outcome === "queued" || d.outcome === "running")));
const threadWaitingDispatches = computed(() => waitingDispatches.value.filter(d => d.botWorkspaceId === thread.value?.workspaceId));
const needsInput = computed(() => threadWaitingDispatches.value.filter(d => d.state === "needs_input").length);
const members = computed(() => agents.list.value.filter(a => a.workspaceId === thread.value?.workspaceId).sort((a,b) => b.activityAt - a.activityAt));
const active = computed(() => members.value.find(a => a.key === agentKey.value) ?? members.value[0] ?? null);
defineExpose({ dock, conversation, agentCount: computed(() => members.value.length) });
const panel = ref(!props.isCompact && innerWidth >= 1180);
const side = ref<"Dispatched" | "Knowledge" | "Schedules">("Dispatched");
const openedKnowledge = ref(false);
watch(side, value => { if (value === "Knowledge") openedKnowledge.value = true; });
const chat = ref(false);
const showing = computed(() => props.visible && config.value?.enabled && !settings.value && (!props.isCompact || (chat.value && !panel.value)));
const viewed = computed(() => showing.value ? active.value : null);
watch(viewed, value => emit("view", value), { immediate: true });
const readyKey = ref<string | null>(null);
watch([showing, readyKey], ([visible, key]) => emit("ready", visible ? key : null));
watch(settings, open => { if (open) readyKey.value = null; });
watch(() => active.value?.key, key => {
  if (key && !agentKey.value) agentKey.value = key;
  backgroundWork.value = [];
  footerModel.value = null;
  readyKey.value = null;
});
function push(pane: "chat" | "panel" | "settings") {
  if (!props.isCompact) return;
  const current = history.state?.botPane;
  if (current === pane) return;
  if (pane === "chat" && current) {
    // A link from a panel over chat can reuse that chat; from the list, replace the tool.
    if (history.state.botDepth === 2) history.back();
    else history.replaceState({ litepaseoDetail: true, botPane: pane, botDepth: 1 }, "");
    return;
  }
  history.pushState({ litepaseoDetail: true, botPane: pane, botDepth: current ? 2 : 1 }, "");
}
function pop() {
  if (!props.isCompact) return;
  const pane = history.state?.botPane;
  panel.value = pane === "panel";
  settings.value = pane === "settings";
  chat.value = pane === "chat";
}
window.addEventListener("popstate", pop);
watch(() => props.isCompact, compact => {
  panel.value = !compact && innerWidth >= 1180;
  chat.value = !compact;
});
function select(id: string) {
  settings.value = false;
  if (id !== threadId.value) agentKey.value = null;
  threadId.value = id;
  push("chat");
  chat.value = true;
  if (props.isCompact) panel.value = false;
  void loadMarkstream();
}
function back() {
  if (props.isCompact && history.state?.botPane) history.back();
  else if (settings.value) settings.value = false;
  else emit("back");
}
watch([link, threads.list, () => props.visible], ([id, list, visible]) => {
  if (!visible) return;
  if (id && list.some(t => t.workspaceId === id)) {
    select(id);
    link.value = null;
  } else if (!props.isCompact && !thread.value && list.length) select(list[0].workspaceId);
}, { immediate: true });
function togglePanel() {
  if (panel.value && props.isCompact) return back();
  if (!panel.value) push("panel");
  panel.value = !panel.value;
}
function timelineClick(event: MouseEvent) {
  const anchor = (event.target as HTMLElement)?.closest("a");
  const file = parseFileLink(anchor?.getAttribute("href"));
  if (!file || file.kind === "copy") return emit("timelineClick", event);
  event.preventDefault();
  side.value = "Knowledge";
  if (!panel.value) togglePanel();
  void nextTick(() => knowledge.value?.open(file.path, file.kind === "reveal"));
}
const rewinding = ref(false);
function rewind(messageId: string, text: string, mode: RewindMode) {
  const a = viewed.value;
  if (!a || rewinding.value) return;
  void props.action(async () => {
    rewinding.value = true;
    try {
      await props.api(agentPath(a) + "/rewind", "POST", { messageId, mode }, 120_000);
      if (mode !== "files" && viewed.value?.key === a.key && !props.composer.prompt.value.trim()) {
        props.composer.prompt.value = text;
        void nextTick(props.composer.autosize);
      }
    } finally { rewinding.value = false; }
  });
}
const context = computed<TimelineContext>(() => {
  const a = active.value;
  return { base: a ? "/api" + agentPath(a) : "", cwd: a?.cwd ?? "", workspace: config.value?.botCwd,
    session: a?.key, localHost: !!host.value?.local, rewindModes: a?.rewind, rewinding, rewind };
});
provide(TIMELINE_CONTEXT, context);

function save({ hostId, botCwd, existing, ...launch }: BotLaunch & { hostId: string; botCwd: string; existing: boolean }) {
  void props.action(async () => {
    if (config.value?.enabled) {
      state.value = await props.api("/bot/config", "PATCH", {
        ...launch, modeId: launch.modeId ?? null, thinkingOptionId: launch.thinkingOptionId ?? null,
      });
      back();
    } else {
      const result = await props.api("/bot/enable", "POST", { ...launch, hostId, botCwd, existing }, 180_000);
      state.value = result;
      select(result.thread.workspaceId);
    }
  });
}
async function manage(op: "repair" | "disable") {
  const disable = op === "disable";
  if (!await confirmAction({ title: disable ? "Disable Bot?" : "Repair knowledge files?",
    message: disable ? "Threads and knowledge files are kept." : "Restore missing presets and sync projects.md without replacing your notes.",
    confirmLabel: disable ? "Disable" : "Repair", danger: disable })) return;
  await props.action(async () => {
    state.value = await props.api(`/bot/${op}`, "POST", {}, 180_000);
    back();
  });
}
function create(agent = false) {
  void props.action(async () => {
    const id = threadId.value;
    const result = await props.api(agent ? `/bot/threads/${id}/agents` : "/bot/threads", "POST", {}, 180_000);
    if (!agent) select(result.workspaceId);
    else if (threadId.value === id) agentKey.value = result.key;
  });
}
const menu = shallowRef<BotThread | null>(null);
const title = ref("");
function actions(t: BotThread) { menu.value = t; title.value = t.title; }
const removal = ref<"archive" | "delete" | null>(null), retarget = ref("");
const bound = computed(() => schedules.list.value.filter(s => s.status === "active" && s.targetMode === "thread" && s.targetWorkspaceId === menu.value?.workspaceId));
async function update(t: BotThread, op: "pin" | "title" | "archive" | "restore" | "delete", confirmed = false) {
  const remove = op === "delete" || op === "archive";
  const label = op === "delete" ? "Delete" : "Archive";
  if (remove && !confirmed && bound.value.length) {
    removal.value = op;
    retarget.value = "";
    return;
  }
  if (remove && !confirmed && !await confirmAction({ title: `${label} “${t.title}”?`, confirmLabel: label, danger: op === "delete",
    message: op === "delete" ? "This thread will also be hidden from Archived. The host keeps its history." : "You can restore it from Archived." })) return;
  await props.action(async () => {
    const path = `/bot/threads/${t.workspaceId}`;
    const body = op === "pin" ? { pinned: !t.pinned } : op === "title" ? { title: title.value.trim() }
      : confirmed ? retarget.value ? { scheduleAction: "retarget", retargetWorkspaceId: retarget.value } : { scheduleAction: "pause" } : {};
    await props.api(op === "delete" ? path : `${path}/${op}`, op === "delete" ? "DELETE" : "POST", body, 120_000);
    menu.value = null;
    removal.value = null;
    if (op === "restore") select(t.workspaceId);
    if (remove && t.workspaceId === threadId.value && chat.value && props.isCompact) back();
  });
}
onUnmounted(() => {
  stream.close();
  window.removeEventListener("popstate", pop);
  emit("view", null);
  emit("ready", null);
});
</script>

<template>
  <section v-if="!state" class="empty"><span class="spinner"></span><p>Connecting to Bot…</p></section>
  <BotOnboarding v-else-if="!config?.enabled || settings" :key="String(config?.enabled)" :state="state" :api="api" :busy="busy" @back="back" @save="save" @repair="manage('repair')" @disable="manage('disable')" />
  <div v-else class="chat-split bot-page">
    <BotThreadList v-show="!isCompact || (!chat && !panel)" :api="api" :threads="threads.list.value" :agents="agents.list.value" :waiting-dispatches="waitingDispatches" :selected="threadId" :busy="busy"
      @back="back" @new="create()" @select="select" @menu="actions" @error="emit('error', $event)" @restore="update($event, 'restore')"
      :schedule-alerts="alerts.length" @schedules="side = 'Schedules'; if (!panel) togglePanel()"
      @settings="settings = true; push('settings')" @knowledge="togglePanel" />
    <section v-show="!isCompact || (chat && !panel)" class="chat">
      <ChatHeader v-if="thread && active" mode="bot" :agent="active" :thread="{ name: thread.title, pinnedAt: thread.pinned ? thread.updatedAt : 0, branch: null }"
          :host-label="host?.label" show-host :parent="null" :subagents="null" :agents="members" :selected-key="active.key" :tabs="tabs"
          @back="back" @select-agent="agentKey = $event" @new-agent="create(true)" @menu="actions(thread)" @knowledge="togglePanel"
          @rename-agent="emit('renameAgent', $event)" @close-agent="emit('closeAgent', $event)" @agent-menu="(a,e) => emit('agentMenu', a, e)" />
      <div v-if="threadWaitingDispatches.length" class="bot-waiting">
        <span role="status">
          <span class="status-dot" :class="needsInput ? 'is-attention' : 'is-waiting'"></span>
          <template v-if="needsInput">Waiting · {{ needsInput }} need{{ needsInput === 1 ? 's' : '' }} input</template>
          <template v-else>Waiting on {{ threadWaitingDispatches.length }} agent{{ threadWaitingDispatches.length === 1 ? '' : 's' }}</template>
        </span>
        <div class="dispatch-chips">
          <button v-for="d in threadWaitingDispatches" :key="d.id" class="chat-chip" :class="{ 'is-attention': d.state === 'needs_input' }"
            :disabled="!d.state || !d.workspaceTitle" :title="d.workspaceTitle || d.title" @click="emit('open', `${d.targetHostId}:${d.targetAgentId}`)">
            <span>{{ d.hostLabel }} · {{ d.targetProject }}</span>
            {{ !d.connected ? 'offline' : d.state === 'needs_input' ? 'needs input' : d.outcome }}
          </button>
        </div>
        <button v-if="!panel || side !== 'Dispatched'" class="btn btn-sm" @click="side = 'Dispatched'; if (!panel) togglePanel()">Dispatched</button>
      </div>
      <template v-if="thread && active">
        <ConversationView ref="conversation" :key="active.key" :agent="active" :pane-active="!!showing" :timeline-visible="!!showing"
          :api="api" :context="context" :host-label="host?.label ?? ''" :settled="live && host?.state === 'connected' && !active.turnActive"
          :footer-model="footerModel" :suggestions-ready="suggestionsReady" :optimistic="composer.optimistic"
          :on-add-to-chat="onAddToChat" :on-send-to-chat="onSendToChat" @ready="readyKey = $event" @timeline-click="timelineClick"
          @background-work="(key, list) => key === active?.key && (backgroundWork = list)" @suggestion="composer.offerSuggestion"
          @error="emit('error', $event)" @unauthorized="emit('unauthorized')" />
        <ComposerDock v-if="showing" ref="dock" :composer="composer" :agent="active" :api="api" :busy="busy" :host-connected="host?.state === 'connected'"
          :background-work="backgroundWork" :has-gen-ui="() => conversation?.hasGenUiHistory() ?? false"
          @model="({ agentKey: key, modelId, label }) => footerModel = { key, modelId, label }" />
      </template>
      <div v-else class="empty">
        <button class="icon-btn back" aria-label="Back to threads" @click="back"><Icon name="back" :size="16" /></button>
        <p>{{ host?.state !== 'connected' ? 'Bot host offline' : thread ? 'Waiting for an agent…' : 'Start a Bot thread' }}</p>
        <button class="btn" :disabled="busy || host?.state !== 'connected'" @click="create(!!thread)">{{ thread ? 'New agent' : 'New thread' }}</button>
      </div>
    </section>
    <aside v-show="panel" class="bot-panel">
      <nav aria-label="Bot tools">
        <button class="btn btn-sm" :aria-pressed="side === 'Dispatched'" @click="side = 'Dispatched'">Dispatched</button>
        <button class="btn btn-sm" :aria-pressed="side === 'Knowledge'" @click="side = 'Knowledge'">Knowledge</button>
        <button class="btn btn-sm" :aria-pressed="side === 'Schedules'" @click="side = 'Schedules'">⏰ Schedules</button>
        <span class="grow"></span>
        <button class="icon-btn" aria-label="Close panel" @click="togglePanel"><Icon name="close" :size="16" /></button>
      </nav>
      <BotDispatchedPanel v-if="panel && side === 'Dispatched'" :items="dispatches.list.value" :selected="threadId" @open="emit('open', $event)" />
      <BotSchedulesPanel v-if="panel && side === 'Schedules'" :api="api" :items="schedules.list.value" :threads="threads.list.value" :selected="threadId" />
      <BotKnowledgePanel v-if="openedKnowledge || side === 'Knowledge'" v-show="side === 'Knowledge'" ref="knowledge" :api="api" />
    </aside>
    <div v-if="menu && removal" class="overlay" @mousedown.self="removal = null" @keydown.esc="removal = null">
      <form class="sheet sheet-small" role="dialog" aria-label="Bound schedules" @submit.prevent="update(menu!, removal!, true)">
        <header class="sheet-head"><h2>{{ removal === 'archive' ? 'Archive' : 'Delete' }} “{{ menu.title }}”?</h2></header>
        <div class="sheet-body">
          <p>Active schedules: {{ bound.map(s => s.name).join(', ') }}</p>
          <label class="field"><span>Schedule action</span><select v-model="retarget">
            <option value="">Pause schedules</option>
            <option v-for="other in threads.list.value.filter(t => t.workspaceId !== menu?.workspaceId)" :key="other.workspaceId" :value="other.workspaceId">Retarget to {{ other.title }}</option>
          </select></label>
          <p v-if="removal === 'delete'">This thread will also be hidden from Archived. The host keeps its history.</p>
        </div>
        <footer class="sheet-foot">
          <button type="button" class="btn" @click="removal = null">Cancel</button>
          <button class="btn btn-primary" :disabled="busy">{{ retarget ? 'Retarget' : 'Pause' }} schedules &amp; {{ removal }}</button>
        </footer>
      </form>
    </div>
    <div v-else-if="menu" class="overlay" @mousedown.self="menu = null" @keydown.esc="menu = null">
      <form class="sheet sheet-small" role="dialog" aria-label="Bot thread actions" @submit.prevent="update(menu!, 'title')">
        <header class="sheet-head"><h2>Thread actions</h2><button type="button" class="icon-btn" aria-label="Close" @click="menu = null"><Icon name="close" :size="16" /></button></header>
        <div class="sheet-body"><label class="field"><span>Title</span><input v-model="title" maxlength="200" required /></label></div>
        <footer class="sheet-foot">
          <button type="button" class="btn btn-ghost" :disabled="busy" @click="update(menu, 'delete')">Delete</button>
          <button type="button" class="btn" :disabled="busy" @click="update(menu, 'archive')">Archive</button>
          <button type="button" class="btn" :disabled="busy" @click="update(menu, 'pin')">{{ menu.pinned ? 'Unpin' : 'Pin' }}</button>
          <button class="btn btn-primary" :disabled="busy || !title.trim()">Rename</button>
        </footer>
      </form>
    </div>
  </div>
</template>

<style scoped>
.bot-page, .bot-page > .chat { container-type: inline-size; }
.bot-waiting, .bot-waiting [role=status], .dispatch-chips { display: flex; align-items: center; gap: 6px; }
.bot-waiting { flex: none; padding: 6px 12px; border-bottom: 1px solid var(--border); background: var(--surface-1); font-size: 12px; }
.bot-waiting [role=status] { white-space: nowrap; font-weight: 500; }
.dispatch-chips { flex: 1; overflow-x: auto; }
.dispatch-chips .chat-chip { flex: none; max-width: 260px; background: var(--surface-0); }
.dispatch-chips .chat-chip:hover { background: var(--selected); }
.dispatch-chips span { overflow: hidden; text-overflow: ellipsis; color: var(--fg); }
@container (max-width: 660px) {
  .bot-waiting { flex-wrap: wrap; justify-content: space-between; }
  .dispatch-chips { order: 1; flex-basis: 100%; }
}
.bot-panel { display: flex; flex-direction: column; width: min(36%, 540px); min-width: 330px; background: var(--surface-1); border-left: 1px solid var(--border); }
.bot-panel nav { min-height: 44px; display: flex; align-items: center; padding: 4px 6px; gap: 3px; overflow-x: auto; border-bottom: 1px solid var(--border); }
.bot-panel nav .btn { padding-inline: 6px; white-space: nowrap; }
.bot-panel [aria-pressed=true] { background: var(--selected); }
@media (max-width: 760px) { .bot-panel { width: 100%; min-width: 0; } }
.sheet-foot { flex-wrap: wrap; }
@media (min-width: 761px) {
  @container (max-width: 900px) {
    .bot-panel { position: absolute; inset: 0 0 0 auto; z-index: 3; width: 60%; }
  }
}
</style>
