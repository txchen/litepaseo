<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch, watchEffect } from "vue";
import {
  BOARD_COLUMNS,
  boardTags,
  CARD_TAG_MAX,
  CARD_TAGS_MAX,
  type AgentSummary,
  type Board,
  type BoardCard as Card,
  type BotDispatch,
  type BotThread,
  type CardPatch,
  type WorkspaceSummary,
} from "../shared/wire.ts";
import type { DirectoryStore } from "./directory-store.ts";
import Icon from "./Icon.vue";
import { newId } from "./id.ts";
import { safeGetItem, safeSetItem } from "./safe-storage.ts";
import TaskCard from "./TaskCard.vue";
import TaskDialog from "./TaskDialog.vue";
import {
  agentLiveStatus,
  botThreadLiveStatus,
  filterCards,
  moveCard,
  shiftCardInColumn,
  type TaskLiveStatus,
} from "./tasks.ts";
import type { BoardActions } from "./use-board-actions.ts";

const DONE_COLLAPSED_KEY = "litepaseo-tasks-done-collapsed";
const DONE_LIMIT = 15;
const TASK_DRAG_MIME = "application/x-litepaseo-task";

const props = defineProps<{
  board: Board;
  boardActions: BoardActions;
  botEnabled: boolean;
  botThreads: BotThread[];
  botThreadsLoaded: boolean;
  botAgents: AgentSummary[];
  botWaitingDispatches: BotDispatch[];
  /** Agents a task can link to. */
  store: DirectoryStore<AgentSummary>;
  workspaceStore: DirectoryStore<WorkspaceSummary>;
  /** The open agent, offered first as a link. */
  active: AgentSummary | null;
  hostLabels: Map<string, string>;
  action: (fn: () => Promise<void>) => Promise<void>;
  busy: boolean;
}>();

const emit = defineEmits<{
  back: [];
  open: [key: string];
  openBot: [workspaceId: string];
  startInBot: [card: Card];
}>();

const searchQuery = ref("");
const tagFilter = ref("");
const allTags = computed(() =>
  boardTags(props.board.cards.flatMap((card) => card.tags ?? [])).sort((a, b) => a.localeCompare(b)),
);
watch(allTags, (tags) => {
  if (tagFilter.value && !tags.some((tag) => tag.toLowerCase() === tagFilter.value)) tagFilter.value = "";
});

const isFiltering = computed(() => !!(searchQuery.value.trim() || tagFilter.value));
const filteredCards = computed(() => filterCards(props.board.cards, searchQuery.value, tagFilter.value));
const cardsByColumn = computed(() => {
  const map = new Map<Card["column"], Card[]>(BOARD_COLUMNS.map((c) => [c, []]));
  for (const card of filteredCards.value) map.get(card.column)?.push(card);
  return map;
});

const doneCollapsed = ref(safeGetItem(DONE_COLLAPSED_KEY) === "true");
watch(doneCollapsed, (collapsed) => safeSetItem(DONE_COLLAPSED_KEY, String(collapsed)));
const showAllDone = ref(false);
function visibleCards(column: Card["column"]): Card[] {
  const list = cardsByColumn.value.get(column) ?? [];
  if (column === "Done" && !isFiltering.value && !showAllDone.value && list.length > DONE_LIMIT) {
    return list.slice(0, DONE_LIMIT);
  }
  return list;
}
function hiddenDoneCount(column: Card["column"]): number {
  if (column !== "Done" || isFiltering.value || showAllDone.value) return 0;
  const total = cardsByColumn.value.get("Done")?.length ?? 0;
  return Math.max(0, total - DONE_LIMIT);
}

// Inline quick-add form inside any column.
const addingColumn = ref<Card["column"] | null>(null);
const draftTitle = ref("");
const draftTags = ref("");
const draftInput = ref<HTMLInputElement | HTMLInputElement[] | null>(null);

function openQuickAdd(column: Card["column"]) {
  if (column === "Done" && doneCollapsed.value) doneCollapsed.value = false;
  addingColumn.value = column;
  draftTitle.value = "";
  draftTags.value = "";
  void nextTick(() => {
    const el = Array.isArray(draftInput.value) ? draftInput.value[0] : draftInput.value;
    el?.focus();
  });
}
function cancelQuickAdd() {
  addingColumn.value = null;
  draftTitle.value = "";
  draftTags.value = "";
}
async function submitQuickAdd(column: Card["column"]) {
  const title = draftTitle.value.trim();
  if (!title || props.busy) return;
  const tags = boardTags(draftTags.value.split(","));
  if (tags.length > CARD_TAGS_MAX || tags.some((t) => t.length > CARD_TAG_MAX)) {
    await props.action(async () => {
      throw new Error(`Use up to ${CARD_TAGS_MAX} tags of ${CARD_TAG_MAX} characters each.`);
    });
    return;
  }
  const nowTs = Date.now();
  const nextCard: Card = {
    id: newId(),
    title,
    column,
    tags,
    hostId: null,
    agentId: null,
    createdAt: nowTs,
  };
  let nextCards: Card[];
  if (column === "Done") {
    const firstDone = props.board.cards.findIndex((c) => c.column === "Done");
    nextCards = firstDone >= 0
      ? [...props.board.cards.slice(0, firstDone), nextCard, ...props.board.cards.slice(firstDone)]
      : [...props.board.cards, nextCard];
  } else {
    nextCards = [...props.board.cards, nextCard];
  }
  const saved = await props.boardActions.saveCards(nextCards);
  if (!saved) return;
  draftTitle.value = "";
  draftTags.value = "";
  if (isFiltering.value && !filterCards([nextCard], searchQuery.value, tagFilter.value).length) {
    searchQuery.value = "";
    tagFilter.value = "";
  }
  void nextTick(() => {
    const el = Array.isArray(draftInput.value) ? draftInput.value[0] : draftInput.value;
    el?.focus();
  });
}

// Drag and drop: cross-column move and within-column reorder.
const draggingId = ref<string | null>(null);
const dropTarget = ref<{ column: Card["column"]; beforeId: string | null } | null>(null);

function isTaskDrag(event: DragEvent): boolean {
  return !!draggingId.value || !!event.dataTransfer?.types.includes(TASK_DRAG_MIME);
}
function onDragStart(card: Card, event: DragEvent) {
  if (props.busy) return;
  draggingId.value = card.id;
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData(TASK_DRAG_MIME, card.id);
    event.dataTransfer.setData("text/plain", card.id);
  }
}
function resolveDropBefore(column: Card["column"], columnEl: HTMLElement, clientY: number): string | null | "noop" {
  if (column === "Done" && doneCollapsed.value) {
    const source = draggingId.value ? props.board.cards.find((c) => c.id === draggingId.value) : null;
    if (source?.column === "Done") return "noop";
    return null;
  }
  const visible = visibleCards(column);
  const cardEls = Array.from(columnEl.querySelectorAll<HTMLElement>(".task-board-card"));
  let beforeId: string | null = null;
  for (const el of cardEls) {
    const rect = el.getBoundingClientRect();
    if (clientY < rect.top + rect.height / 2) {
      beforeId = el.dataset.taskId ?? null;
      break;
    }
  }
  // Suppress no-op drop indicators when hovering a card's own current visible position.
  if (draggingId.value) {
    const dragIdx = visible.findIndex((c) => c.id === draggingId.value);
    if (dragIdx >= 0) {
      if (beforeId === draggingId.value) return "noop";
      const nextVisible = visible[dragIdx + 1]?.id ?? null;
      if (beforeId === nextVisible) return "noop";
      if (beforeId === null && dragIdx === visible.length - 1) return "noop";
    }
  }
  return beforeId;
}
function onColumnDragOver(column: Card["column"], event: DragEvent) {
  if (!isTaskDrag(event)) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
  const el = event.currentTarget as HTMLElement | null;
  if (!el) return;
  const resolved = resolveDropBefore(column, el, event.clientY);
  dropTarget.value = resolved === "noop" ? null : { column, beforeId: resolved };
}
function onColumnDragLeave(column: Card["column"], event: DragEvent) {
  const el = event.currentTarget as HTMLElement | null;
  const related = event.relatedTarget as Node | null;
  if (el && related && el.contains(related)) return;
  if (dropTarget.value?.column === column) dropTarget.value = null;
}
async function onDrop(column: Card["column"], event: DragEvent) {
  if (!isTaskDrag(event)) return;
  event.preventDefault();
  const id =
    draggingId.value
    || event.dataTransfer?.getData(TASK_DRAG_MIME)
    || event.dataTransfer?.getData("text/plain")
    || "";
  const el = event.currentTarget as HTMLElement | null;
  let resolved: string | null | "noop" =
    dropTarget.value?.column === column
      ? dropTarget.value.beforeId
      : el
        ? resolveDropBefore(column, el, event.clientY)
        : null;
  draggingId.value = null;
  dropTarget.value = null;
  if (!id || props.busy || resolved === "noop") return;
  const source = props.board.cards.find((c) => c.id === id);
  if (!source) return;
  // When dropping at the bottom of folded or truncated Done: prepend cross-column completions so they stay visible,
  // and keep same-column reorders within the visible window rather than burying them past hidden cards.
  if (column === "Done" && resolved === null && (doneCollapsed.value || hiddenDoneCount("Done") > 0)) {
    if (source.column !== "Done") {
      resolved = props.board.cards.find((c) => c.column === "Done")?.id ?? null;
    } else if (!doneCollapsed.value) {
      resolved = (cardsByColumn.value.get("Done") ?? [])[DONE_LIMIT]?.id ?? null;
    }
  }
  const next = moveCard(props.board.cards, id, column, resolved);
  if (!next) return;
  await props.boardActions.saveCards(next);
}
function onDragEnd() {
  draggingId.value = null;
  dropTarget.value = null;
}

// Linked Bot & Agent live statuses.
const botThreadMap = computed(() => new Map(props.botThreads.map((t) => [t.workspaceId, t])));
function isBotAvailable(workspaceId: string): boolean {
  return !props.botEnabled || !props.botThreadsLoaded || botThreadMap.value.has(workspaceId);
}
function botTitle(workspaceId: string): string {
  if (!isBotAvailable(workspaceId)) return "Bot thread unavailable";
  return botThreadMap.value.get(workspaceId)?.title || "Bot thread";
}
const botStatuses = computed(() => {
  const map = new Map<string, TaskLiveStatus>();
  for (const card of props.board.cards) {
    const ws = card.botWorkspaceId;
    if (!ws || map.has(ws) || !isBotAvailable(ws)) continue;
    map.set(ws, botThreadLiveStatus(ws, props.botAgents, props.botWaitingDispatches, botThreadMap.value.get(ws)));
  }
  return map;
});
function cardAgent(card: Card): AgentSummary | null {
  props.store.version.value;
  return card.hostId && card.agentId ? props.store.get(`${card.hostId}:${card.agentId}`) ?? null : null;
}
function cardAgentStatus(card: Card): TaskLiveStatus | null {
  const agent = cardAgent(card);
  if (!agent) return null;
  props.workspaceStore.version.value;
  const ws = agent.workspaceId ? props.workspaceStore.get(`${agent.hostId}:${agent.workspaceId}`) : undefined;
  return agentLiveStatus(agent, ws);
}

// Task detail modal.
const openTaskId = ref<string | null>(null);
const openTask = computed(() => props.board.cards.find((c) => c.id === openTaskId.value) ?? null);
const openTaskOrder = computed(() => {
  const task = openTask.value;
  if (!task) return { up: false, down: false };
  const sameCol = props.board.cards.filter((c) => c.column === task.column);
  const idx = sameCol.findIndex((c) => c.id === task.id);
  return { up: idx > 0, down: idx >= 0 && idx < sameCol.length - 1 };
});
async function shiftOpenTask(delta: -1 | 1) {
  if (!openTask.value || props.busy) return;
  const next = shiftCardInColumn(props.board.cards, openTask.value.id, delta);
  if (next) await props.boardActions.saveCards(next);
}

// 1-second clock runs only while the tab is visible and at least one rendered card (or open dialog) is running.
const now = ref(Date.now());
const pageHidden = ref(document.hidden);
const hasRunningLink = computed(() => {
  props.store.version.value;
  const rendered: Card[] = [];
  for (const column of BOARD_COLUMNS) {
    if (column === "Done" && doneCollapsed.value) continue;
    rendered.push(...visibleCards(column));
  }
  if (openTask.value) rendered.push(openTask.value);
  for (const card of rendered) {
    if (card.botWorkspaceId) {
      const s = botStatuses.value.get(card.botWorkspaceId);
      if (s?.state === "running" && s.turnStartedAt) return true;
    }
    if (card.hostId && card.agentId) {
      const a = props.store.get(`${card.hostId}:${card.agentId}`);
      if (a?.state === "running" && a.turnStartedAt) return true;
    }
  }
  return false;
});
watchEffect((cleanup) => {
  if (pageHidden.value || !hasRunningLink.value) return;
  now.value = Date.now();
  const timer = setInterval(() => {
    now.value = Date.now();
  }, 1000);
  cleanup(() => clearInterval(timer));
});
function onVisibilityChange() {
  pageHidden.value = document.hidden;
  if (!document.hidden) now.value = Date.now();
}
onMounted(() => document.addEventListener("visibilitychange", onVisibilityChange));
onUnmounted(() => document.removeEventListener("visibilitychange", onVisibilityChange));

const linkChoices = computed(() => {
  props.store.version.value;
  const recent = props.store.range(0, 30);
  const open = props.active;
  const list = open ? [open, ...recent.filter((a) => a.key !== open.key)] : recent;
  const many = props.hostLabels.size > 1;
  return list.map((a) => ({
    key: a.key,
    label: (a.title || `${a.provider} · ${a.project}`) + (many ? ` (${props.hostLabels.get(a.hostId) ?? a.hostId})` : ""),
  }));
});
function openCardAgent(card: Card) {
  if (card.hostId && card.agentId) emit("open", `${card.hostId}:${card.agentId}`);
}
function toggleTagFilter(tag: string) {
  const key = tag.toLowerCase();
  tagFilter.value = tagFilter.value === key ? "" : key;
}
function clearFilters() {
  searchQuery.value = "";
  tagFilter.value = "";
}
async function patchCard(card: Card, change: CardPatch) {
  await props.boardActions.patchCard(card, change);
}
async function removeCard(card: Card) {
  const ok = await props.boardActions.removeCard(card);
  if (ok && openTaskId.value === card.id) openTaskId.value = null;
}
</script>

<template>
  <section class="page tasks-page">
    <header class="page-head tasks-head">
      <button class="icon-btn back" aria-label="Back" @click="emit('back')">
        <Icon name="back" :size="18" />
      </button>
      <div class="tasks-head-title">
        <h1>Tasks</h1>
        <p class="subtle">Plan and track work across projects and Bot threads.</p>
      </div>
      <div class="tasks-head-actions">
        <label class="tasks-search" :class="{ active: !!searchQuery }">
          <Icon name="search" :size="14" />
          <input
            v-model="searchQuery"
            type="search"
            placeholder="Search tasks…"
            aria-label="Search tasks"
          />
        </label>
        <button type="button" class="btn btn-primary tasks-new-btn" :disabled="busy" @click="openQuickAdd('Todo')">
          <Icon name="plus" :size="15" />New task
        </button>
      </div>
    </header>

    <div class="page-body wide plan">
      <div v-if="allTags.length || isFiltering" class="tasks-toolbar">
        <div v-if="allTags.length" class="plan-tags tag-filter" role="group" aria-label="Filter by tag">
          <button type="button" class="plan-tag" :aria-pressed="!tagFilter" @click="tagFilter = ''">All</button>
          <button
            v-for="tag in allTags"
            :key="tag"
            type="button"
            class="plan-tag"
            :aria-pressed="tagFilter === tag.toLowerCase()"
            @click="toggleTagFilter(tag)"
          >
            {{ tag }}
          </button>
        </div>
        <div v-if="isFiltering" class="tasks-filter-meta">
          <span class="subtle small">Showing {{ filteredCards.length }} of {{ board.cards.length }}</span>
          <button type="button" class="btn btn-sm btn-ghost" @click="clearFilters">Clear</button>
        </div>
      </div>

      <div class="board tasks-board" :class="{ 'done-folded': doneCollapsed }">
        <section
          v-for="column in BOARD_COLUMNS"
          :key="column"
          class="column"
          :class="[
            'col-' + column.toLowerCase(),
            {
              'is-folded': column === 'Done' && doneCollapsed,
              'is-drop-target': dropTarget?.column === column,
              'is-drop-end': dropTarget?.column === column && dropTarget.beforeId === null && !(column === 'Done' && doneCollapsed),
            },
          ]"
          :data-column="column"
          @dragover="onColumnDragOver(column, $event)"
          @dragleave="onColumnDragLeave(column, $event)"
          @drop="onDrop(column, $event)"
        >
          <div class="column-head">
            <span class="column-dot" aria-hidden="true"></span>
            <h3>{{ column }}</h3>
            <span class="count">{{ cardsByColumn.get(column)!.length }}</span>
            <button
              v-if="!(column === 'Done' && doneCollapsed)"
              type="button"
              class="icon-btn column-tool"
              :aria-label="'Add task to ' + column"
              :title="'Add task to ' + column"
              :disabled="busy"
              @click="openQuickAdd(column)"
            >
              <Icon name="plus" :size="14" />
            </button>
            <button
              v-if="column === 'Done'"
              type="button"
              class="icon-btn column-tool"
              :aria-label="doneCollapsed ? 'Expand Done' : 'Collapse Done'"
              :title="doneCollapsed ? 'Expand Done' : 'Collapse Done'"
              @click="doneCollapsed = !doneCollapsed"
            >
              <Icon :name="doneCollapsed ? 'chevron-left' : 'chevron-right'" :size="14" />
            </button>
          </div>

          <template v-if="!(column === 'Done' && doneCollapsed)">
            <div class="column-cards">
              <TaskCard
                v-for="card in visibleCards(column)"
                :key="card.id"
                :card="card"
                :active-tag="tagFilter"
                :agent="cardAgent(card)"
                :agent-status="cardAgentStatus(card)"
                :bot-title="card.botWorkspaceId ? botTitle(card.botWorkspaceId) : null"
                :bot-available="card.botWorkspaceId ? isBotAvailable(card.botWorkspaceId) : true"
                :bot-status="card.botWorkspaceId ? (botStatuses.get(card.botWorkspaceId) ?? null) : null"
                :bot-enabled="botEnabled"
                :busy="busy"
                :dragging="draggingId === card.id"
                :drop-before="dropTarget?.column === column && dropTarget.beforeId === card.id && draggingId !== card.id"
                :now="now"
                @open-task="openTaskId = card.id"
                @filter-tag="toggleTagFilter"
                @open-agent="openCardAgent(card)"
                @open-bot="card.botWorkspaceId && emit('openBot', card.botWorkspaceId)"
                @start-in-bot="emit('startInBot', card)"
                @unlink-bot="patchCard(card, { botWorkspaceId: null })"
                @unlink-agent="patchCard(card, { link: null })"
                @drag-start="onDragStart(card, $event)"
                @drag-end="onDragEnd"
              />
              <p v-if="!cardsByColumn.get(column)!.length && addingColumn !== column" class="column-empty">
                {{ isFiltering ? "No matches" : "Drop a task here" }}
              </p>
            </div>

            <button
              v-if="hiddenDoneCount(column) > 0"
              type="button"
              class="btn btn-sm btn-ghost column-more"
              @click="showAllDone = true"
            >
              Show all {{ cardsByColumn.get(column)!.length }} completed
            </button>

            <form
              v-if="addingColumn === column"
              class="card quick-add-form"
              @submit.prevent="submitQuickAdd(column)"
              @keydown.esc.prevent="cancelQuickAdd"
            >
              <input
                ref="draftInput"
                v-model="draftTitle"
                placeholder="Task title…"
                :aria-label="'New ' + column + ' task title'"
                maxlength="300"
                required
              />
              <input
                v-model="draftTags"
                placeholder="Tags (comma-separated, optional)"
                aria-label="New task tags"
              />
              <div class="quick-add-actions">
                <button type="submit" class="btn btn-sm btn-primary" :disabled="busy || !draftTitle.trim()">Add task</button>
                <button type="button" class="btn btn-sm btn-ghost" @click="cancelQuickAdd">Cancel</button>
              </div>
            </form>
            <button
              v-else
              type="button"
              class="column-add-btn"
              :disabled="busy"
              @click="openQuickAdd(column)"
            >
              <Icon name="plus" :size="14" />Add task
            </button>
          </template>
        </section>
      </div>
    </div>

    <TaskDialog
      v-if="openTask"
      :key="openTask.id"
      :card="openTask"
      :tags="allTags"
      :links="linkChoices"
      :bot-title="openTask.botWorkspaceId ? botTitle(openTask.botWorkspaceId) : null"
      :bot-available="openTask.botWorkspaceId ? isBotAvailable(openTask.botWorkspaceId) : true"
      :bot-status="openTask.botWorkspaceId ? (botStatuses.get(openTask.botWorkspaceId) ?? null) : null"
      :bot-enabled="botEnabled"
      :linked-name="cardAgent(openTask) ? cardAgent(openTask)!.title || cardAgent(openTask)!.provider : null"
      :agent-status="cardAgentStatus(openTask)"
      :can-move-up="openTaskOrder.up"
      :can-move-down="openTaskOrder.down"
      :now="now"
      :busy="busy"
      @close="openTaskId = null"
      @patch="patchCard(openTask, $event)"
      @comment="boardActions.commentCard(openTask, $event)"
      @uncomment="boardActions.uncommentCard(openTask, $event)"
      @remove="removeCard(openTask)"
      @open="openCardAgent(openTask); openTaskId = null"
      @open-bot="emit('openBot', $event); openTaskId = null"
      @start-in-bot="emit('startInBot', openTask); openTaskId = null"
      @move-up="shiftOpenTask(-1)"
      @move-down="shiftOpenTask(1)"
    />
  </section>
</template>
