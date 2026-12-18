<script setup lang="ts">
import { computed, ref, shallowRef, watch } from "vue";
import { scheduleAlert, type BotSchedule, type BotScheduleRun, type BotThread } from "../shared/wire.ts";
import { confirmAction } from "./confirm.ts";
import type { Api } from "./use-api.ts";

const props = defineProps<{ api: Api; items: BotSchedule[]; threads: BotThread[]; selected: string | null }>();
const kinds = ["Cron", "Interval", "Once"] as const;
const intervals = ["15m", "30m", "1h", "6h", "1d"];
const presets = [
  ["Hourly", "0 * * * *"], ["Daily 9:00", "0 9 * * *"], ["Weekdays 9:00", "0 9 * * 1-5"], ["Weekly Mon 9:00", "0 9 * * 1"],
];
const busy = ref(false), error = ref("");
const alerts = computed(() => props.items.filter(scheduleAlert));
const threadName = (id: string | null) => props.threads.find(t => t.workspaceId === id)?.title ?? "Missing thread";
const time = (ms: number | null) => ms == null ? "—" : new Date(ms).toLocaleString();
function localTime(date: Date) {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, -1);
}
function onceExpression(value: string) {
  const date = new Date(value), offset = -date.getTimezoneOffset();
  if (!Number.isFinite(date.getTime()) || localTime(date).slice(0, 16) !== value.slice(0, 16)) throw new Error("Choose a valid local time.");
  const pad = (n: number) => String(n).padStart(2, "0");
  return `@once ${localTime(date)}${offset >= 0 ? "+" : "-"}${pad(Math.floor(Math.abs(offset) / 60))}:${pad(Math.abs(offset) % 60)}`;
}
function shortcut(minutes?: number) {
  const date = new Date(Date.now() + (minutes ?? 0) * 60_000);
  if (!minutes) { date.setDate(date.getDate() + 1); date.setHours(9, 0, 0, 0); }
  return localTime(date).slice(0, 16);
}
function draft(s?: BotSchedule) {
  const expiry = s?.expiresAt == null ? null : new Date(s.expiresAt);
  const target = s?.targetMode === "thread" ? s.targetWorkspaceId : props.selected;
  const kind = s?.cron.startsWith("@once ") ? "Once" : s?.cron.startsWith("@every ") ? "Interval" : "Cron";
  return { id: s?.id, name: s?.name ?? "", prompt: s?.prompt ?? "", kind: kind as typeof kinds[number],
    cron: kind === "Cron" && s ? s.cron : presets[1][1], interval: kind === "Interval" && s ? s.cron.slice(7) : "30m",
    once: kind === "Once" && s ? localTime(new Date(s.cron.slice(6))) : "",
    timezone: s?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone, targetMode: s?.targetMode ?? "dedicated",
    targetWorkspaceId: props.threads.find(t => t.workspaceId === target)?.workspaceId ?? "",
    provider: s?.provider ?? "", model: s?.model ?? "", modeId: s?.modeId ?? "", thinkingOptionId: s?.thinkingOptionId ?? "",
    maxRuns: s?.maxRuns ?? "", expiry: expiry ? localTime(expiry) : "" };
}
const form = ref<ReturnType<typeof draft> | null>(null);
watch(() => props.threads, threads => {
  if (form.value && !threads.some(t => t.workspaceId === form.value?.targetWorkspaceId)) form.value.targetWorkspaceId = "";
});
const logsId = ref(""), logs = shallowRef<BotScheduleRun[]>([]);
const logsFor = computed(() => props.items.find(s => s.id === logsId.value));
const base = "/bot/schedules";
let logsRequest = 0;
async function loadLogs(id: string) {
  const request = ++logsRequest;
  const current = () => request === logsRequest && logsFor.value?.id === id;
  try {
    const rows = await props.api(`${base}/${id}/logs`);
    if (current()) logs.value = rows;
  } catch (e) { if (current()) error.value = (e as Error).message; }
}
watch(logsFor, s => { if (s) void loadLogs(s.id); });
function edit(s?: BotSchedule) { error.value = ""; form.value = draft(s); }
async function perform(fn: () => Promise<void>) {
  busy.value = true; error.value = "";
  try { await fn(); } catch (e) { error.value = (e as Error).message; }
  finally { busy.value = false; }
}
function save() {
  const { id, kind, once, interval, timezone, expiry, maxRuns, targetWorkspaceId, provider, model, thinkingOptionId, modeId, ...fields } = form.value!;
  void perform(async () => {
    if (kind === "Interval") fields.cron = `@every ${interval}`;
    if (kind === "Once") {
      const original = props.items.find(s => s.id === id)?.cron;
      fields.cron = original?.startsWith("@once ") && localTime(new Date(original.slice(6))) === once ? original : onceExpression(once);
    }
    await props.api(id ? `${base}/${id}` : base, id ? "PATCH" : "POST", { ...fields,
      timezone: kind === "Cron" ? timezone : undefined,
      targetWorkspaceId: fields.targetMode === "thread" ? targetWorkspaceId : null,
      expiresAt: expiry ? Date.parse(expiry) : null, maxRuns: maxRuns === "" ? null : Number(maxRuns),
      provider: provider || null, model: model || null, thinkingOptionId: thinkingOptionId || null, modeId: modeId || null });
    form.value = null;
  });
}
async function action(s: BotSchedule, op: "pause" | "resume" | "delete" | "run" | "stop") {
  if (op === "delete" && !await confirmAction({ title: `Delete “${s.name}”?`, message: "Run logs will be deleted. Bot threads will be kept.",
    danger: true, confirmLabel: "Delete" })) return;
  await perform(async () => {
    const path = `${base}/${s.id}`;
    const result = await props.api(op === "delete" ? path : `${path}/${op}`, op === "delete" ? "DELETE" : "POST", {}, 180_000);
    if (op === "run") {
      const expanded = logsId.value === s.id;
      logs.value = [result, ...(expanded ? logs.value.filter(r => r.id !== result.id) : [])];
      if (expanded) void loadLogs(s.id);
      else logsId.value = s.id;
    }
  });
}
</script>

<template>
  <section aria-label="Bot schedules">
    <div v-for="s in alerts" :key="s.id" role="alert">
      {{ scheduleAlert(s) }} <button class="btn btn-sm" @click="edit(s)">Edit target</button>
      <button v-if="s.pauseReason !== 'target_thread_removed'" class="btn btn-sm" :disabled="busy" @click="action(s, 'resume')">Resume</button>
    </div>
    <button class="btn" :disabled="busy" @click="edit()">Create schedule</button>
    <p v-if="!items.length" class="row-sub">No schedules yet.</p>
    <p v-if="error && !form" role="alert">{{ error }}</p>
    <article v-for="s in items" :key="s.id">
      <header><strong>{{ s.name }}</strong><span class="badge">{{ s.status }}</span></header>
      <span v-if="s.cron.startsWith('@once ')">Once · {{ time(Date.parse(s.cron.slice(6))) }}</span>
      <span v-else-if="s.cron.startsWith('@every ')">Every {{ s.cron.slice(7) }}</span>
      <span v-else><code>{{ s.cron }}</code> · {{ s.timezone }}</span>
      <span><span class="badge">{{ s.targetMode === 'thread' ? 'Thread: ' + threadName(s.targetWorkspaceId) : s.targetMode === 'dedicated' ? '⏰ Dedicated' : 'New thread' }}</span>
        <span v-if="s.maxRuns"> · {{ s.runCount }} / {{ s.maxRuns }} runs</span></span>
      <div class="row-sub">Next: {{ time(s.nextRunAt) }}<br />Last: {{ time(s.lastRunAt) }}</div>
      <div class="actions">
        <button class="btn btn-sm" :disabled="busy" @click="action(s, s.status === 'active' ? 'pause' : 'resume')">{{ s.status === 'active' ? 'Pause' : 'Resume' }}</button>
        <button v-if="s.running" class="btn btn-sm btn-danger" :disabled="busy" @click="action(s, 'stop')">Stop</button>
        <button class="btn btn-sm" :disabled="busy" @click="action(s, 'run')">Run Once</button>
        <button class="btn btn-sm" :disabled="busy" @click="edit(s)">Edit</button>
        <button class="btn btn-sm" :aria-expanded="logsId === s.id" @click="logs = []; logsId = logsId === s.id ? '' : s.id">Run Logs</button>
        <button class="btn btn-sm btn-ghost" :disabled="busy" @click="action(s, 'delete')">Delete</button>
      </div>
      <div v-if="logsId === s.id" class="logs" aria-label="Run logs">
        <p v-if="!logs.length">No runs yet.</p>
        <p v-for="r in logs" :key="r.id">{{ time(r.startedAt) }} · {{ r.scheduledFor === null ? 'Manual' : 'Scheduled' }} · <strong>{{ r.outcome }}</strong>
          <span v-if="r.error"> · {{ r.error }}</span></p>
      </div>
    </article>
    <Teleport to="body">
      <div v-if="form" class="overlay" @mousedown.self="!busy && (form = null)" @keydown.esc="!busy && (form = null)">
        <form class="sheet sheet-small" role="dialog" aria-label="Schedule settings" @submit.prevent="save">
          <header class="sheet-head"><h2>{{ form.id ? 'Edit' : 'Create' }} schedule</h2></header>
          <div class="sheet-body fields">
            <label class="field"><span>Name</span><input v-model.trim="form.name" required maxlength="200" /></label>
            <div class="segmented" role="group" aria-label="Schedule kind">
              <button v-for="kind in kinds" :key="kind" type="button" :class="{ chosen: form.kind === kind }" :aria-pressed="form.kind === kind" @click="form.kind = kind">{{ kind }}</button>
            </div>
            <template v-if="form.kind === 'Cron'">
              <div class="actions"><button v-for="[label, cron] in presets" :key="label" class="btn btn-sm" type="button" :aria-pressed="form.cron === cron" @click="form.cron = cron">{{ label }}</button></div>
              <label class="field"><span>Cron (minute hour day month weekday)</span><input v-model.trim="form.cron" required /></label>
              <label class="field"><span>Timezone</span><input v-model.trim="form.timezone" required placeholder="America/New_York" /></label>
            </template>
            <template v-else-if="form.kind === 'Interval'">
              <div class="actions"><button v-for="value in intervals" :key="value" class="btn btn-sm" type="button" :aria-pressed="form.interval === value" @click="form.interval = value">{{ value }}</button></div>
              <label class="field"><span>Interval (1m to 30d)</span><input v-model.trim="form.interval" required pattern="[1-9][0-9]*[mhd]" placeholder="30m, 2h or 1d" /></label>
            </template>
            <template v-else>
              <div class="actions">
                <button class="btn btn-sm" type="button" @click="form.once = shortcut(30)">+30m</button>
                <button class="btn btn-sm" type="button" @click="form.once = shortcut(120)">+2h</button>
                <button class="btn btn-sm" type="button" @click="form.once = shortcut()">Tomorrow 9 AM</button>
              </div>
              <label class="field"><span>Run at (local time)</span><input v-model="form.once" type="datetime-local" step="any" required /></label>
            </template>
            <label class="field"><span>Target</span><select v-model="form.targetMode">
              <option value="dedicated">⏰ Dedicated thread</option><option value="thread">Existing thread</option><option value="new">New thread each run</option>
            </select></label>
            <label v-if="form.targetMode === 'thread'" class="field"><span>Bot thread</span><select v-model="form.targetWorkspaceId" required>
              <option disabled value="">Choose a thread…</option>
              <option v-for="t in threads" :key="t.workspaceId" :value="t.workspaceId">{{ t.title }}</option>
            </select></label>
            <label class="field"><span>Prompt</span><textarea v-model="form.prompt" rows="4" required></textarea></label>
            <label class="field"><span>Maximum successful runs</span><input v-model="form.maxRuns" type="number" min="1" placeholder="Unlimited" /></label>
            <label class="field"><span>Expires at (local time)</span><input v-model="form.expiry" type="datetime-local" step="any" /></label>
            <details><summary>Provider overrides</summary>
              <label class="field"><span>Provider</span><input v-model.trim="form.provider" /></label>
              <label class="field"><span>Model</span><input v-model.trim="form.model" /></label>
              <label class="field"><span>Thinking</span><input v-model.trim="form.thinkingOptionId" /></label>
              <label class="field"><span>Mode</span><input v-model.trim="form.modeId" /></label>
            </details>
            <p v-if="error" role="alert">{{ error }}</p>
          </div>
          <footer class="sheet-foot"><button type="button" class="btn" :disabled="busy" @click="form = null">Cancel</button>
            <button class="btn btn-primary" :disabled="busy || !form.prompt.trim()">Save schedule</button></footer>
        </form>
      </div>
    </Teleport>
  </section>
</template>

<style scoped>
section { flex: 1; overflow: auto; font-size: 13px; padding: 10px; overflow-wrap: anywhere; }
article { display: grid; gap: 8px; padding: 10px; border: 1px solid var(--border); border-radius: 8px; margin-top: 10px; }
article header, .actions { display: flex; gap: 5px; align-items: center; flex-wrap: wrap; }
article header { justify-content: space-between; }
.logs { max-height: 220px; overflow: auto; font-size: 12px; }
p { padding: 5px 0; }
[role=alert] { color: var(--warn); margin-bottom: 8px; }
.fields { display: flex; flex-direction: column; gap: 12px; }
.fields > * { flex-shrink: 0; }
.segmented button { flex: 1; }
summary { cursor: pointer; }
[aria-pressed=true] { background: var(--selected); }
</style>
