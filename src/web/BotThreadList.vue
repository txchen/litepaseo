<script setup lang="ts">
import { computed, ref, shallowRef } from "vue";
import { AGENT_STATE_PRIORITY, type AgentState, type AgentSummary, type BotThread, type BotDispatch } from "../shared/wire.ts";
import type { Api } from "./use-api.ts";
import Icon from "./Icon.vue";

const props = defineProps<{ api: Api; scheduleAlerts: number; waitingDispatches: BotDispatch[]; threads: BotThread[]; agents: AgentSummary[]; selected: string | null; busy: boolean }>();
const emit = defineEmits<{ select: [id: string]; new: []; back: []; settings: []; knowledge: []; schedules: []; menu: [t: BotThread]; restore: [t: BotThread]; error: [message: string] }>();
const archived = shallowRef<BotThread[] | null>(null);
const offset = ref<number | null>(null), loading = ref(false);
async function load(start = 0) {
  loading.value = true;
  try {
    const result = await props.api(`/bot/threads/archived?offset=${start}`);
    archived.value = [...(start ? archived.value ?? [] : []), ...result.items];
    offset.value = result.nextOffset;
  } catch (e) { emit("error", (e as Error).message); }
  finally { loading.value = false; }
}
const dot = (state?: AgentState) => state === "needs_input" ? "attention" : state === "failed" ? "error" : state;
const activityByThread = computed(() => {
  const result = new Map<string, { count: number; attention: boolean }>();
  for (const d of props.waitingDispatches) {
    const pill = result.get(d.botWorkspaceId) ?? { count: 0, attention: false };
    pill.count++;
    pill.attention ||= d.state === "needs_input";
    result.set(d.botWorkspaceId, pill);
  }
  return result;
});
const groups = computed(() => {
  const activity = new Map<string, number>();
  const status = new Map<string, AgentState>();
  for (const [id, { attention }] of activityByThread.value) status.set(id, attention ? "needs_input" : "waiting");
  for (const a of props.agents) if (a.workspaceId) {
    const id = a.workspaceId;
    activity.set(id, Math.max(activity.get(id) ?? 0, a.activityAt));
    const state = a.state === "done" && a.unread ? "unread" : a.state;
    if (AGENT_STATE_PRIORITY[state] < AGENT_STATE_PRIORITY[status.get(id) ?? "done"]) status.set(id, state);
  }
  const time = (t: BotThread) => activity.get(t.workspaceId) || t.createdAt;
  return [true, false].map(pinned => ({ label: pinned ? "Pinned" : "Recent", status,
    threads: props.threads.filter(t => t.pinned === pinned).sort((a, b) => time(b) - time(a)) }));
});
</script>

<template>
  <aside class="bot-threads">
    <header>
      <button class="icon-btn back" aria-label="Back to sessions" @click="emit('back')"><Icon name="back" :size="18" /></button>
      <strong>Bot</strong><span class="grow"></span>
      <button class="icon-btn" aria-label="Dispatched, Knowledge and Schedules" @click="emit('knowledge')"><Icon name="folder" :size="15" /></button>
      <button class="icon-btn" aria-label="Bot settings" @click="emit('settings')"><Icon name="gear" :size="15" /></button>
    </header>
    <button class="btn" :disabled="busy" @click="emit('new')"><Icon name="plus" :size="14" />New thread</button>
    <button v-if="scheduleAlerts" class="side-row attention" aria-live="polite" @click="emit('schedules')">⏰ {{ scheduleAlerts }} paused · Review schedules</button>
    <nav aria-label="Bot threads">
      <template v-for="group in groups" :key="group.label">
        <p v-if="group.threads.length" class="side-label">{{ group.label }}</p>
        <div v-for="t in group.threads" :key="t.workspaceId" class="bot-row" :class="{ chosen: selected === t.workspaceId }" @contextmenu.prevent="emit('menu', t)">
          <button @click="emit('select', t.workspaceId)">
            <span v-if="group.status.has(t.workspaceId)" class="status-dot" :class="'is-' + dot(group.status.get(t.workspaceId))"></span>
            <span v-if="t.scheduleId" title="Dedicated schedule thread">⏰ </span>{{ t.title }}
          </button>
          <span v-if="activityByThread.has(t.workspaceId)" class="badge" :class="{ attention: activityByThread.get(t.workspaceId)?.attention }"
            title="Active dispatches">{{ activityByThread.get(t.workspaceId)?.attention ? '!' : '↗' }} {{ activityByThread.get(t.workspaceId)?.count }}</span>
          <button class="icon-btn" :aria-label="'Actions for ' + t.title" @click="emit('menu', t)"><Icon name="more" :size="15" /></button>
        </div>
      </template>
    </nav>
    <button class="side-row" :disabled="loading" @click="archived ? archived = null : load()"><Icon name="archive" :size="15" />Archived</button>
    <section v-if="archived" class="archive-drawer">
      <p v-if="!archived.length" class="row-sub">No archived threads</p>
      <div v-for="t in archived" :key="t.workspaceId" class="bot-row"><span>{{ t.title }}</span>
        <button class="btn btn-sm" :disabled="busy" @click="emit('restore', t); archived = null">Restore</button>
      </div>
      <button v-if="offset !== null" class="btn btn-sm" :disabled="loading" @click="load(offset)">More</button>
    </section>
  </aside>
</template>

<style scoped>
.bot-threads { display: flex; flex-direction: column; width: clamp(174px, 18%, 260px); border-right: 1px solid var(--border); background: var(--surface-1); padding: 0 8px 10px; font-size: 13px; }
header, .bot-row { display: flex; align-items: center; gap: 4px; padding: 4px; }
header { min-height: 44px; font-size: 15px; }
nav { flex: 1; overflow: auto; }
p { padding: 12px 4px 4px; }
.bot-row { border-radius: 7px; }
.bot-row:hover, .bot-row.chosen { background: var(--surface-3); }
.bot-row > :first-child { flex: 1; text-align: left; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; padding: 5px 2px; }
.status-dot { display: inline-block; margin-right: 6px; vertical-align: 1px; }
.attention { color: var(--warn); }
.archive-drawer { max-height: 50%; overflow: auto; border-top: 1px solid var(--border); }
@media (max-width: 760px) { .bot-threads { width: 100%; } }
</style>
