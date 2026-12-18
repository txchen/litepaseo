<script setup lang="ts">
import { ref, watch } from "vue";
import type { AgentSummary, Board, BoardCard, BotThread, Permission, WorkspaceSummary } from "../shared/wire.ts";
import type { FileLink } from "./timeline-display.ts";
import type { PermissionResponse } from "./agent-board.ts";
import AgentBoard from "./AgentBoard.vue";
import { confirmAction } from "./confirm.ts";
import type { DirectoryStore } from "./directory-store.ts";
import Icon from "./Icon.vue";
import PlanBoard from "./PlanBoard.vue";
import { safeGetItem, safeSetItem } from "./safe-storage.ts";
import { agentPath as path, type Api } from "./use-api.ts";

/** Kanban: live agent lanes (default) or the hand-made plan. */
const props = defineProps<{
  botEnabled: boolean;
  botThreads: BotThread[];
  botThreadsLoaded: boolean;
  hosts: { id: string; state: string; archivedAgentsFilter?: boolean }[];
  store: DirectoryStore<AgentSummary>;
  workspaceStore: DirectoryStore<WorkspaceSummary>;
  /** The open agent, offered first when linking a task. */
  active: AgentSummary | null;
  hostLabels: Map<string, string>;
  hostByServer?: Map<string, string>;
  hostFilter: string | null;
  query: string;
  api: Api;
  /** Runs a request with the app's busy flag and error toast. */
  action: (fn: () => Promise<void>) => Promise<void>;
  busy: boolean;
}>();
const board = defineModel<Board>("board", { required: true });
const emit = defineEmits<{ startInBot: [card: BoardCard]; openBot: [workspaceId: string]; back: []; rename: [agent: AgentSummary]; file: [file: Exclude<FileLink, { kind: "copy" }>]; open: [key: string] }>();

const mode = ref<"agents" | "plan">(safeGetItem("litepaseo-board-mode") === "plan" ? "plan" : "agents");
watch(mode, (next) => safeSetItem("litepaseo-board-mode", next));
async function respondPermission(agent: AgentSummary, permission: Permission, response: PermissionResponse) {
  await props.action(async () => void (await props.api(path(agent) + "/permissions/" + encodeURIComponent(permission.id), "POST", response)));
}
async function stopAgent(a: AgentSummary) {
  if (!(await confirmAction({ title: `Stop “${a.title || "this session"}”?`, message: "This interrupts the current turn.", confirmLabel: "Stop", danger: true }))) return;
  await props.action(async () => void (await props.api(path(a) + "/stop", "POST")));
}
async function markRead(a: AgentSummary) {
  await props.action(async () => void (await props.api(path(a) + "/read", "POST", {})));
}
async function archiveAgent(a: AgentSummary) {
  if (!(await confirmAction({ title: `Archive “${a.title || "this session"}”?`, message: "It leaves the board and sidebar; the host keeps its history.", confirmLabel: "Archive" }))) return;
  await props.action(async () => void (await props.api(path(a) + "/archive", "POST", {})));
}
async function reopen(agent: AgentSummary) {
  const { workspaceId } = agent;
  if (!workspaceId) return;
  await props.action(async () => {
    const base = `/hosts/${encodeURIComponent(agent.hostId)}/workspaces/${encodeURIComponent(workspaceId)}`;
    const { key } = await props.api(`${base}/archived-agents/${encodeURIComponent(agent.id)}/restore`, "POST", {}, 120_000);
    emit("open", key);
  });
}
</script>

<template>
  <section class="page">
    <header class="page-head">
      <button class="icon-btn back" aria-label="Back" @click="emit('back')">
        <Icon name="back" :size="18" />
      </button>
      <div>
        <h1>Kanban</h1>
        <p class="subtle">
          {{
            mode === "agents"
              ? "Every agent by state, updated live."
              : "Your own plan. Moving a card never changes an agent."
          }}
        </p>
      </div>
      <div class="segmented head-toggle" role="radiogroup" aria-label="Board">
        <button role="radio" :aria-checked="mode === 'agents'" :class="{ chosen: mode === 'agents' }" @click="mode = 'agents'">Agents</button>
        <button role="radio" :aria-checked="mode === 'plan'" :class="{ chosen: mode === 'plan' }" @click="mode = 'plan'">Plan</button>
      </div>
    </header>
    <div class="page-body wide" :class="{ plan: mode === 'plan' }">
      <AgentBoard
        v-if="mode === 'agents'"
        :store="store"
        :workspace-store="workspaceStore"
        :host-by-server="hostByServer"
        :host-labels="hostLabels"
        :host-filter="hostFilter"
        :query="query"
        :busy="busy"
        :archive-hosts="hosts.filter(h => h.state === 'connected' && h.archivedAgentsFilter).map(h => h.id)"
        @reopen="reopen"
        @rename="emit('rename', $event)"
        @file="emit('file', $event)"
        :respond-permission="respondPermission"
        @open="(key) => emit('open', key)"
        @stop="stopAgent"
        @read="markRead"
        @archive="archiveAgent"
      />
      <PlanBoard
        v-else
        v-model:board="board"
        :bot-enabled="botEnabled"
        :bot-threads="botThreads"
        :bot-threads-loaded="botThreadsLoaded"
        @start-in-bot="emit('startInBot', $event)"
        @open-bot="emit('openBot', $event)"
        :store="store"
        :active="active"
        :host-labels="hostLabels"
        :api="api"
        :action="action"
        :busy="busy"
        @open="(key) => emit('open', key)"
      />
    </div>
  </section>
</template>
