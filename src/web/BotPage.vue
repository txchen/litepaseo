<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, provide, ref, shallowRef, watch, watchEffect } from "vue";
import {
  boardTags,
  type AgentBackgroundWorkItem,
  type AgentSummary,
  type Board,
  type BoardCard,
  type BotCompactionRecord,
  type BotLaunch,
  type BotThreadScheduleRun,
  type HostState,
  type RewindMode,
  type WorkspaceSummary,
} from "../shared/wire.ts";
import BotDispatchedPanel from "./BotDispatchedPanel.vue";
import BotKnowledgePanel from "./BotKnowledgePanel.vue";
import BotOnboarding from "./BotOnboarding.vue";
import BotSchedulesPanel from "./BotSchedulesPanel.vue";
import type { DirectoryStore } from "./directory-store.ts";
import type { BotSession } from "./use-bot-session.ts";
import ChatHeader from "./ChatHeader.vue";
import ComposerDock from "./ComposerDock.vue";
import ConversationView from "./ConversationView.vue";
import Icon from "./Icon.vue";
import TaskDialog from "./TaskDialog.vue";
import { confirmAction } from "./confirm.ts";
import { agentLiveStatus, botThreadLiveStatus } from "./tasks.ts";
import { TIMELINE_CONTEXT, parseFileLink, type TimelineContext } from "./timeline-display.ts";
import { agentPath, type Api } from "./use-api.ts";
import type { BoardActions } from "./use-board-actions.ts";
import type { Composer } from "./use-composer.ts";
import { useWorkspaceTabs } from "./use-workspace-tabs.ts";

const props = defineProps<{
  session: BotSession; api: Api; busy: boolean; action: (fn: () => Promise<void>) => Promise<void>;
  hosts: HostState[]; composer: Composer; suggestionsReady: boolean; visible: boolean; isCompact: boolean;
  board: Board; boardActions: BoardActions;
  agentStore: DirectoryStore<AgentSummary>; workspaceStore: DirectoryStore<WorkspaceSummary>;
  hostLabels: Map<string, string>;
  onAddToChat: (key: string, text: string) => void; onSendToChat: (key: string, text: string) => void;
}>();
const emit = defineEmits<{
  open: [key: string]; select: [id: string]; new: []; togglePanel: []; openTasks: [];
  view: [agent: AgentSummary | null]; ready: [key: string | null]; back: []; error: [message: string]; unauthorized: [];
  timelineClick: [event: MouseEvent]; renameAgent: [a: AgentSummary]; closeAgent: [a: AgentSummary]; agentMenu: [a: AgentSummary, event: MouseEvent];
}>();
const { state, live, settings, panel, side, thread, threadId, agentKey, threads, agents, dispatches, schedules, waitingDispatches, openMenu } = props.session;
const config = computed(() => state.value?.config);
const host = computed(() => props.hosts.find(h => h.id === config.value?.hostId));
const dock = ref<InstanceType<typeof ComposerDock> | null>(null);
const conversation = ref<InstanceType<typeof ConversationView> | null>(null);
const knowledge = ref<InstanceType<typeof BotKnowledgePanel> | null>(null);
const tabs = useWorkspaceTabs(computed(() => threadId.value ?? ""), matchMedia("(max-width: 760px)"));
const footerModel = shallowRef<{ key: string; modelId?: string | null; label: string } | null>(null);
const backgroundWork = shallowRef<AgentBackgroundWorkItem[]>([]);
const contextCompacted = ref(false);

const threadWaitingDispatches = computed(() => waitingDispatches.value.filter(d => d.botWorkspaceId === thread.value?.workspaceId));
const needsInput = computed(() => threadWaitingDispatches.value.filter(d => d.state === "needs_input").length);
const threadTasks = computed(() => {
  const ws = thread.value?.workspaceId;
  return ws ? props.board.cards.filter(c => c.botWorkspaceId === ws) : [];
});
const openTaskId = ref<string | null>(null);
const openTask = computed(() => props.board.cards.find(c => c.id === openTaskId.value) ?? null);
watch(threadId, () => { openTaskId.value = null; });
const allTaskTags = computed(() =>
  boardTags(props.board.cards.flatMap(card => card.tags ?? [])).sort((a, b) => a.localeCompare(b)),
);
const taskLinkChoices = computed(() => {
  props.agentStore.version.value;
  const many = props.hostLabels.size > 1;
  return props.agentStore.range(0, 30).map(a => ({
    key: a.key,
    label: (a.title || `${a.provider} · ${a.project}`) + (many ? ` (${props.hostLabels.get(a.hostId) ?? a.hostId})` : ""),
  }));
});
function taskAgent(card: BoardCard) {
  props.agentStore.version.value;
  return card.hostId && card.agentId ? props.agentStore.get(`${card.hostId}:${card.agentId}`) ?? null : null;
}
function taskAgentStatus(card: BoardCard) {
  const a = taskAgent(card);
  if (!a) return null;
  props.workspaceStore.version.value;
  const ws = a.workspaceId ? props.workspaceStore.get(`${a.hostId}:${a.workspaceId}`) : undefined;
  return agentLiveStatus(a, ws);
}
const openTaskBotTitle = computed(() => {
  const ws = openTask.value?.botWorkspaceId;
  if (!ws) return null;
  return threads.value.find(t => t.workspaceId === ws)?.title || "Bot thread";
});
const openTaskBotStatus = computed(() => {
  const ws = openTask.value?.botWorkspaceId;
  if (!ws) return null;
  return botThreadLiveStatus(ws, agents.value, waitingDispatches.value, threads.value.find(t => t.workspaceId === ws));
});
const taskNow = ref(Date.now());
const taskPageHidden = ref(document.hidden);
const openTaskRunning = computed(() => {
  const task = openTask.value;
  if (!task) return false;
  const botRunning = !!(openTaskBotStatus.value?.state === "running" && openTaskBotStatus.value.turnStartedAt);
  const agentStatus = taskAgentStatus(task);
  const agentRunning = !!(agentStatus?.state === "running" && agentStatus.turnStartedAt);
  return botRunning || agentRunning;
});
watchEffect((cleanup) => {
  if (taskPageHidden.value || !openTaskRunning.value) return;
  taskNow.value = Date.now();
  const timer = setInterval(() => { taskNow.value = Date.now(); }, 1000);
  cleanup(() => clearInterval(timer));
});
function onTaskVisibilityChange() {
  taskPageHidden.value = document.hidden;
  if (!document.hidden) taskNow.value = Date.now();
}
onMounted(() => document.addEventListener("visibilitychange", onTaskVisibilityChange));
async function removeTask(card: BoardCard) {
  const ok = await props.boardActions.removeCard(card);
  if (ok && openTaskId.value === card.id) openTaskId.value = null;
}
function openTaskBot(workspaceId: string) {
  openTaskId.value = null;
  if (workspaceId !== thread.value?.workspaceId) emit("select", workspaceId);
}
const members = computed(() => agents.value.filter(a => a.workspaceId === thread.value?.workspaceId).sort((a,b) => b.activityAt - a.activityAt));
const active = computed(() => members.value.find(a => a.key === agentKey.value) ?? members.value[0] ?? null);
defineExpose({ dock, conversation, agentCount: computed(() => members.value.length) });
const openedKnowledge = ref(false);
watch([panel, side], ([open, value]) => { if (open && value === "Knowledge") openedKnowledge.value = true; }, { immediate: true });
const showing = computed(() => props.visible && config.value?.enabled && !settings.value && (!props.isCompact || !panel.value));
const viewed = computed(() => showing.value ? active.value : null);
watch(viewed, value => emit("view", value), { immediate: true });
const readyKey = ref<string | null>(null);
watch([showing, readyKey], ([visible, key]) => emit("ready", visible ? key : null));
watch(settings, open => { if (open) readyKey.value = null; });
watch(() => active.value?.key, key => {
  if (key && !agentKey.value) agentKey.value = key;
  backgroundWork.value = [];
  contextCompacted.value = false;
  footerModel.value = null;
  readyKey.value = null;
}, { immediate: true });
function showPanel(tool: typeof side.value) {
  side.value = tool;
  if (!panel.value) emit("togglePanel");
}
function timelineClick(event: MouseEvent) {
  const anchor = (event.target as HTMLElement)?.closest("a");
  const file = parseFileLink(anchor?.getAttribute("href"));
  if (!file || file.kind === "copy") return emit("timelineClick", event);
  event.preventDefault();
  showPanel("Knowledge");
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
const openDispatch = (key: string) => emit("open", key);
const scheduleRuns = shallowRef<ReadonlyMap<string, BotThreadScheduleRun>>(new Map());
const compactions = shallowRef<ReadonlyMap<string, BotCompactionRecord>>(new Map());
let scheduleRunsSeq = 0;
watch([() => thread.value?.workspaceId ?? null, schedules, () => active.value?.contextUsed ?? null], ([ws]) => {
  const seq = ++scheduleRunsSeq;
  if (!ws || !config.value?.enabled) {
    if (scheduleRuns.value.size) scheduleRuns.value = new Map();
    if (compactions.value.size) compactions.value = new Map();
    return;
  }
  void props.api(`/bot/threads/${encodeURIComponent(ws)}/schedule-runs`).then((data: {
    items?: BotThreadScheduleRun[];
    compactions?: BotCompactionRecord[];
  }) => {
    if (disposed || seq !== scheduleRunsSeq) return;
    const runMap = new Map<string, BotThreadScheduleRun>();
    for (const item of data.items ?? []) runMap.set(item.messageId, item);
    scheduleRuns.value = runMap;
    const compactMap = new Map<string, BotCompactionRecord>();
    for (const item of data.compactions ?? []) compactMap.set(item.messageId, item);
    compactions.value = compactMap;
  }).catch(() => {});
}, { immediate: true });
const context = computed<TimelineContext>(() => {
  const a = active.value;
  return { base: a ? "/api" + agentPath(a) : "", cwd: a?.cwd ?? "", workspace: config.value?.botCwd,
    session: a?.key, localHost: !!host.value?.local, rewindModes: a?.rewind, rewinding, rewind,
    dispatches, scheduleRuns, compactions, openDispatch,
    loadDispatchEvent: a?.workspaceId ? (id, messageId, reports) => {
      const query = new URLSearchParams({ botHostId: a.hostId, botWorkspaceId: a.workspaceId!, botAgentId: a.id, messageId });
      if (reports) query.set("reports", "1");
      return props.api(`/bot/events/${encodeURIComponent(id)}?${query}`);
    } : undefined };
});
provide(TIMELINE_CONTEXT, context);

// The stream and its state outlive this page when a footer tab is opened.
let disposed = false;
function save({ hostId, botCwd, existing, ...launch }: BotLaunch & { hostId: string; botCwd: string; existing: boolean }) {
  void props.action(async () => {
    if (config.value?.enabled) {
      const result = await props.api("/bot/config", "PATCH", {
        ...launch, modeId: launch.modeId ?? null, thinkingOptionId: launch.thinkingOptionId ?? null,
      });
      if (disposed) return;
      state.value = result;
      emit("back");
    } else {
      const result = await props.api("/bot/enable", "POST", { ...launch, hostId, botCwd, existing }, 180_000);
      if (disposed) return;
      state.value = result;
      props.session.select(result.thread.workspaceId, true);
      emit("select", result.thread.workspaceId);
    }
  });
}
async function manage(op: "repair" | "disable") {
  const disable = op === "disable";
  if (!await confirmAction({ title: disable ? "Disable Bot?" : "Repair knowledge files?",
    message: disable ? "Threads and knowledge files are kept." : "Restore missing presets and sync projects.md without replacing your notes.",
    confirmLabel: disable ? "Disable" : "Repair", danger: disable })) return;
  await props.action(async () => {
    const result = await props.api(`/bot/${op}`, "POST", {}, 180_000);
    if (disposed) return;
    state.value = result;
    emit("back");
  });
}
function createAgent() {
  void props.action(async () => {
    const id = threadId.value;
    const result = await props.api(`/bot/threads/${id}/agents`, "POST", {}, 180_000);
    if (!disposed && threadId.value === id) agentKey.value = result.key;
  });
}
onUnmounted(() => {
  disposed = true;
  document.removeEventListener("visibilitychange", onTaskVisibilityChange);
  emit("view", null);
  emit("ready", null);
});
</script>

<template>
  <section v-if="!state" class="empty"><span class="spinner"></span><p>Connecting to Bot…</p></section>
  <BotOnboarding v-else-if="!config?.enabled || settings" :key="String(config?.enabled)" :state="state" :api="api" :busy="busy" @back="emit('back')" @save="save" @repair="manage('repair')" @disable="manage('disable')" />
  <div v-else class="chat-split bot-page">
    <section v-show="!isCompact || !panel" class="chat">
      <ChatHeader v-if="thread && active" mode="bot" :agent="active" :thread="{ name: thread.title, pinnedAt: thread.pinned ? thread.updatedAt : 0, branch: null }"
          :host-label="host?.label" show-host :parent="null" :subagents="null" :agents="members" :selected-key="active.key" :tabs="tabs"
          @back="emit('back')" @select-agent="agentKey = $event" @new-agent="createAgent" @menu="openMenu(thread, $event)" :bot-panel="panel" @knowledge="emit('togglePanel')"
          @rename-agent="emit('renameAgent', $event)" @close-agent="emit('closeAgent', $event)" @agent-menu="(a,e) => emit('agentMenu', a, e)" />
      <div v-if="threadTasks.length" class="bot-tasks" role="region" aria-label="Linked tasks">
        <div class="bot-task-list">
          <div v-for="task in threadTasks" :key="task.id" class="bot-task-item">
            <span class="bot-task-col" :class="'col-' + task.column.toLowerCase()">{{ task.column }}</span>
            <button type="button" class="bot-task-open" :title="'Open task: ' + task.title" @click="openTaskId = task.id">
              {{ task.title }}
            </button>
            <button
              v-if="task.column !== 'Done'"
              type="button"
              class="btn btn-sm bot-task-action"
              :disabled="busy"
              title="Mark task Done"
              @click="boardActions.patchCard(task, { column: 'Done' })"
            >
              <Icon name="check" :size="13" />Done
            </button>
            <button
              v-else
              type="button"
              class="btn btn-sm btn-ghost bot-task-action"
              :disabled="busy"
              title="Move task back to Doing"
              @click="boardActions.patchCard(task, { column: 'Doing' })"
            >
              Reopen
            </button>
          </div>
        </div>
        <button type="button" class="btn btn-sm btn-ghost bot-tasks-link" title="Open Tasks" @click="emit('openTasks')">
          <Icon name="board" :size="13" />Tasks
        </button>
      </div>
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
        <button v-if="!panel || side !== 'Dispatched'" class="btn btn-sm" @click="showPanel('Dispatched')">Dispatched</button>
      </div>
      <template v-if="thread && active">
        <ConversationView ref="conversation" :key="active.key" :agent="active" :pane-active="!!showing" :timeline-visible="!!showing"
          :api="api" :context="context" :host-label="host?.label ?? ''" :settled="live && host?.state === 'connected' && !active.turnActive"
          :footer-model="footerModel" :suggestions-ready="suggestionsReady" :optimistic="composer.optimistic"
          :on-add-to-chat="onAddToChat" :on-send-to-chat="onSendToChat" @ready="readyKey = $event" @timeline-click="timelineClick"
          @background-work="(key, list) => key === active?.key && (backgroundWork = list)"
          @context-compacted="(key, value) => key === active?.key && (contextCompacted = value)"
          @error="emit('error', $event)" @unauthorized="emit('unauthorized')" />
        <ComposerDock v-if="showing" is-bot ref="dock" :composer="composer" :agent="active" :api="api" :busy="busy" :host-connected="host?.state === 'connected'"
          :background-work="backgroundWork" :context-compacted="contextCompacted" :has-gen-ui="() => conversation?.hasGenUiHistory() ?? false"
          @model="({ agentKey: key, modelId, label }) => footerModel = { key, modelId, label }"
          @unauthorized="emit('unauthorized')" />
      </template>
      <div v-else class="empty">
        <button class="icon-btn back" aria-label="Back to threads" @click="emit('back')"><Icon name="back" :size="16" /></button>
        <p>{{ host?.state !== 'connected' ? 'Bot host offline' : thread ? 'Waiting for an agent…' : 'Start a Bot thread' }}</p>
        <button class="btn" @click="emit('togglePanel')"><Icon name="panel" :size="16" />Dispatched, Knowledge and Schedules</button>
        <button class="btn" :disabled="busy || host?.state !== 'connected'" @click="thread ? createAgent() : emit('new')">{{ thread ? 'New agent' : 'New thread' }}</button>
      </div>
    </section>
    <aside v-show="panel" class="bot-panel">
      <nav aria-label="Bot tools">
        <button class="btn btn-sm" :aria-pressed="side === 'Dispatched'" @click="side = 'Dispatched'">Dispatched</button>
        <button class="btn btn-sm" :aria-pressed="side === 'Knowledge'" @click="side = 'Knowledge'">Knowledge</button>
        <button class="btn btn-sm" :aria-pressed="side === 'Schedules'" @click="side = 'Schedules'">⏰ Schedules</button>
        <span class="grow"></span>
        <button class="icon-btn" aria-label="Close panel" @click="emit('togglePanel')"><Icon name="close" :size="16" /></button>
      </nav>
      <BotDispatchedPanel v-if="panel && side === 'Dispatched'" :items="dispatches" :selected="threadId" @open="emit('open', $event)" />
      <BotSchedulesPanel v-if="panel && side === 'Schedules'" :api="api" :items="schedules" :threads="threads" :selected="threadId" />
      <BotKnowledgePanel v-if="openedKnowledge || (panel && side === 'Knowledge')" v-show="side === 'Knowledge'" ref="knowledge" :api="api" />
    </aside>
    <TaskDialog
      v-if="openTask"
      :key="openTask.id"
      :card="openTask"
      :tags="allTaskTags"
      :links="taskLinkChoices"
      :bot-title="openTaskBotTitle"
      :bot-available="!!openTask.botWorkspaceId && threads.some(t => t.workspaceId === openTask!.botWorkspaceId)"
      :bot-status="openTaskBotStatus"
      :linked-name="taskAgent(openTask) ? taskAgent(openTask)!.title || taskAgent(openTask)!.provider : null"
      :agent-status="taskAgentStatus(openTask)"
      :show-open-tasks="true"
      :now="taskNow"
      :busy="busy"
      @close="openTaskId = null"
      @patch="boardActions.patchCard(openTask, $event)"
      @comment="boardActions.commentCard(openTask, $event)"
      @uncomment="boardActions.uncommentCard(openTask, $event)"
      @remove="removeTask(openTask)"
      @open="openTask.hostId && openTask.agentId && emit('open', `${openTask.hostId}:${openTask.agentId}`); openTaskId = null"
      @open-bot="openTaskBot"
      @open-tasks="openTaskId = null; emit('openTasks')"
    />
  </div>
</template>

<style scoped>
.bot-page, .bot-page > .chat { container-type: inline-size; }
.bot-tasks { display: flex; align-items: flex-start; gap: 8px; flex: none; max-height: 96px; overflow-y: auto; padding: 6px 12px; border-bottom: 1px solid var(--border); background: var(--surface-1); font-size: 12.5px; }
.bot-task-list { display: flex; flex: 1; flex-wrap: wrap; align-items: center; gap: 6px; min-width: 0; }
.bot-task-item { display: inline-flex; align-items: center; gap: 6px; min-width: 0; max-width: 100%; padding: 2px 4px 2px 6px; border: 1px solid var(--border); border-radius: 8px; background: var(--surface-0); }
.bot-task-col { flex: none; padding: 1px 6px; border-radius: 999px; font-size: 11px; font-weight: 600; background: var(--surface-2); color: var(--fg-muted); }
.bot-task-col.col-todo { color: var(--accent); background: var(--accent-soft); }
.bot-task-col.col-doing { color: var(--running); background: var(--running-soft); }
.bot-task-col.col-done { color: var(--unread); background: color-mix(in srgb, var(--unread) 12%, transparent); }
.bot-task-open { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 550; color: var(--fg); padding: 2px 2px; border-radius: 4px; text-align: left; }
.bot-task-open:hover { color: var(--accent); text-decoration: underline; text-underline-offset: 2px; }
.bot-task-action { flex: none; height: 24px; padding: 0 7px; font-size: 11.5px; gap: 3px; }
.bot-tasks-link { flex: none; height: 26px; padding: 0 8px; font-size: 12px; gap: 4px; color: var(--fg-muted); }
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
@media (max-width: 760px) { .bot-panel { width: 100%; min-width: 0; padding-top: env(safe-area-inset-top); } }
@media (min-width: 761px) {
  @container (max-width: 900px) {
    .bot-panel { position: absolute; inset: 0 0 0 auto; z-index: 3; width: 60%; }
  }
}
</style>
