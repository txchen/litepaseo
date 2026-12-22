<script setup lang="ts">
import { computed, ref, watchEffect } from "vue";
import type { BotDispatch } from "../shared/wire.ts";
import { formatDuration } from "./timeline-time.ts";

const props = defineProps<{ items: BotDispatch[]; selected: string | null }>();
const emit = defineEmits<{ open: [key: string] }>();
const all = ref(false), now = ref(Date.now());
const items = computed(() => props.items.filter(d => all.value || !props.selected || d.botWorkspaceId === props.selected)
  .sort((a, b) => Number(!!a.settledAt) - Number(!!b.settledAt) || b.createdAt - a.createdAt));
watchEffect(cleanup => {
  if (!items.value.some(d => !d.settledAt)) return;
  now.value = Date.now();
  const timer = setInterval(() => { now.value = Date.now(); }, 1000);
  cleanup(() => clearInterval(timer));
});
function status(d: BotDispatch) {
  if (d.settledAt) return d.outcome.replaceAll("_", " ");
  if (!d.connected) return "offline";
  if (d.state === "needs_input") return "needs input";
  if (d.state === "running" && d.outcome === "queued") return "running · queued";
  return d.state === "waiting" ? "waiting" : d.outcome;
}
</script>

<template>
  <section aria-label="Dispatched agents">
    <div class="scope">
      <button class="btn btn-sm" :disabled="!selected" :aria-pressed="!!selected && !all" @click="all = false">This thread</button>
      <button class="btn btn-sm" :aria-pressed="!selected || all" @click="all = true">All threads</button>
    </div>
    <p v-if="!items.length" class="row-sub">No dispatches yet.</p>
    <button v-for="d in items" :key="d.id" class="worker" :class="{ attention: !d.settledAt && d.state === 'needs_input' }"
      :disabled="!d.state || !d.workspaceTitle" :title="d.lastError || 'Open workspace'" @click="emit('open', `${d.targetHostId}:${d.targetAgentId}`)">
      <span>{{ d.hostLabel }} <span v-if="d.platform" class="badge">{{ d.platform }}</span> · {{ d.targetProject }}</span>
      <strong>{{ d.workspaceTitle || d.title }}</strong>
      <span>{{ status(d) }} · {{ formatDuration((d.settledAt || now) - d.createdAt) }} <span v-if="!d.settledAt && d.lastHealthyCheckAt">· healthy {{ formatDuration(Math.max(0, now - d.lastHealthyCheckAt)) }} ago</span> <span v-if="d.branch">· {{ d.branch }}</span></span>
      <span v-if="d.diffStat || d.pullRequest">
        <template v-if="d.diffStat"><span class="add">+{{ d.diffStat.additions }}</span> <span class="remove">−{{ d.diffStat.deletions }}</span></template>
        <span v-if="d.pullRequest" class="badge"> PR #{{ d.pullRequest.number }} · {{ d.pullRequest.state }}</span>
      </span>
      <span v-if="!['none', 'delivered'].includes(d.callbackStatus)">Callback {{ d.callbackStatus }}</span>
    </button>
  </section>
</template>

<style scoped>
section { flex: 1; overflow: auto; font-size: 13px; padding: 10px; }
.scope { display: flex; gap: 6px; margin-bottom: 10px; }
[aria-pressed=true], .worker:hover { background: var(--selected); }
.worker { width: 100%; text-align: left; display: grid; gap: 4px; padding: 10px; border: 1px solid var(--border); border-radius: 8px; margin-bottom: 8px; overflow-wrap: anywhere; }
.worker > span { color: var(--fg-muted); font-size: 12px; }
.worker.attention { border-color: var(--warn); }
.worker.attention strong { color: var(--warn); }
.add { color: var(--hl-add); }
.remove { color: var(--hl-del); }
</style>
