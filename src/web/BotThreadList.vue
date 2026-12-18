<script setup lang="ts">
import { computed, ref, shallowRef, watch } from "vue";
import { AGENT_STATE_PRIORITY, scheduleAlert, type AgentState, type BotThread } from "../shared/wire.ts";
import { confirmAction } from "./confirm.ts";
import type { BotSession } from "./use-bot-session.ts";
import type { Api } from "./use-api.ts";
import Icon from "./Icon.vue";

const props = defineProps<{
  api: Api; busy: boolean; action: (fn: () => Promise<void>) => Promise<void>; session: BotSession;
}>();
const emit = defineEmits<{
  select: [id: string]; new: []; removed: []; settings: []; schedules: []; error: [message: string];
}>();
const { state, threads, agents, waitingDispatches, schedules, threadId, menu } = props.session;
const scheduleAlerts = computed(() => schedules.value.filter(scheduleAlert).length);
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
  for (const d of waitingDispatches.value) {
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
  for (const a of agents.value) if (a.workspaceId) {
    const id = a.workspaceId;
    activity.set(id, Math.max(activity.get(id) ?? 0, a.activityAt));
    const state = a.state === "done" && a.unread ? "unread" : a.state;
    if (AGENT_STATE_PRIORITY[state] < AGENT_STATE_PRIORITY[status.get(id) ?? "done"]) status.set(id, state);
  }
  const time = (t: BotThread) => activity.get(t.workspaceId) || t.createdAt;
  return [true, false].map(pinned => ({ label: pinned ? "Pinned" : "Recent", status,
    threads: threads.value.filter(t => t.pinned === pinned).sort((a, b) => time(b) - time(a)) }));
});
const title = ref("");
watch(menu, t => { title.value = t?.title ?? ""; }, { immediate: true });
const removal = ref<"archive" | "delete" | null>(null), retarget = ref("");
const bound = computed(() => schedules.value.filter(s => s.status === "active" && s.targetMode === "thread" && s.targetWorkspaceId === menu.value?.workspaceId));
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
    if (op === "restore") { props.session.select(t.workspaceId, true); emit("select", t.workspaceId); }
    if (remove && t.workspaceId === threadId.value) emit("removed");
  });
}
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
    <button v-if="scheduleAlerts" class="side-row attention" aria-live="polite" @click="emit('schedules')">⏰ {{ scheduleAlerts }} paused · Review schedules</button>
    <nav aria-label="Bot threads">
      <template v-for="group in groups" :key="group.label">
        <p v-if="group.threads.length" class="side-label">{{ group.label }}</p>
        <div v-for="t in group.threads" :key="t.workspaceId" class="bot-row" :class="{ chosen: threadId === t.workspaceId }" @contextmenu.prevent="menu = t">
          <button @click="emit('select', t.workspaceId)">
            <span v-if="group.status.has(t.workspaceId)" class="status-dot" :class="'is-' + dot(group.status.get(t.workspaceId))"></span>
            <span v-if="t.scheduleId" title="Dedicated schedule thread">⏰ </span>{{ t.title }}
          </button>
          <span v-if="activityByThread.has(t.workspaceId)" class="badge" :class="{ attention: activityByThread.get(t.workspaceId)?.attention }"
            title="Active dispatches">{{ activityByThread.get(t.workspaceId)?.attention ? '!' : '↗' }} {{ activityByThread.get(t.workspaceId)?.count }}</span>
          <button class="icon-btn" :aria-label="'Actions for ' + t.title" @click="menu = t"><Icon name="more" :size="15" /></button>
        </div>
      </template>
    </nav>
    <button class="side-row" :disabled="loading" @click="archived ? archived = null : load()"><Icon name="archive" :size="15" />Archived</button>
    <section v-if="archived" class="archive-drawer">
      <p v-if="!archived.length" class="row-sub">No archived threads</p>
      <div v-for="t in archived" :key="t.workspaceId" class="bot-row"><span>{{ t.title }}</span>
        <button class="btn btn-sm" :disabled="busy" @click="update(t, 'restore'); archived = null">Restore</button>
      </div>
      <button v-if="offset !== null" class="btn btn-sm" :disabled="loading" @click="load(offset)">More</button>
    </section>
  </section>
  <Teleport to="body">
    <div v-if="menu && removal" class="overlay" @mousedown.self="removal = null" @keydown.esc="removal = null">
      <form class="sheet sheet-small" role="dialog" aria-label="Bound schedules" @submit.prevent="update(menu!, removal!, true)">
        <header class="sheet-head"><h2>{{ removal === 'archive' ? 'Archive' : 'Delete' }} “{{ menu.title }}”?</h2></header>
        <div class="sheet-body">
          <p>Active schedules: {{ bound.map(s => s.name).join(', ') }}</p>
          <label class="field"><span>Schedule action</span><select v-model="retarget">
            <option value="">Pause schedules</option>
            <option v-for="other in threads.filter(t => t.workspaceId !== menu?.workspaceId)" :key="other.workspaceId" :value="other.workspaceId">Retarget to {{ other.title }}</option>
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
  </Teleport>
</template>

<style scoped>
.bot-threads { display: flex; flex-direction: column; flex: 1; min-height: 0; padding-bottom: 8px; }
.bot-threads > header, .bot-row { display: flex; align-items: center; gap: 4px; padding: 4px; }
.bot-threads > header { min-height: 44px; font-size: 15px; }
.bot-hint { align-items: center; gap: 8px; padding-top: 16px; }
.sheet-foot { flex-wrap: wrap; }
nav { flex: 1; overflow: auto; }
.bot-threads p { padding: 12px 4px 4px; }
.bot-row { border-radius: 7px; }
.bot-row:hover, .bot-row.chosen { background: var(--surface-3); }
.bot-row > :first-child { flex: 1; text-align: left; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; padding: 5px 2px; }
.status-dot { display: inline-block; margin-right: 6px; vertical-align: 1px; }
.attention { color: var(--warn); }
.archive-drawer { max-height: 50%; overflow: auto; border-top: 1px solid var(--border); }
@media (max-width: 760px) { .bot-row { min-height: 44px; } }
</style>
