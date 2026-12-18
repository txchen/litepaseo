<script lang="ts">
// Bounded, memory-only. A new activity time invalidates the cached reply.
const cache = new Map<string, { reply: string; until: number }>();
export function clearPreviews() { cache.clear(); }
</script>
<script setup lang="ts">
import { ref, watch } from "vue";
import type { AgentSummary, WorkspaceSummary } from "../shared/wire.ts";
import { agentPath } from "./use-api.ts";
const props = defineProps<{ thread?: WorkspaceSummary; agent?: AgentSummary }>();
const reply = ref("");
watch(() => {
  const a = props.agent;
  return a && !a.turnActive && a.state !== "running" && a.state !== "needs_input" ? `${a.key}:${a.activityAt}:${a.state}` : null;
}, async (key, _, cleanup) => {
  reply.value = "";
  if (!key || !props.agent) return;
  const hit = cache.get(key);
  if (hit && hit.until > Date.now()) { reply.value = hit.reply; return; }
  const abort = new AbortController();
  cleanup(() => abort.abort());
  try {
    const res = await fetch(`/api${agentPath(props.agent)}/result-preview`, {
      headers: { "x-litepaseo": "1" }, signal: AbortSignal.any([abort.signal, AbortSignal.timeout(8000)]),
    });
    if (!res.ok) return;
    const data = await res.json();
    if (abort.signal.aborted || typeof data.reply !== "string") return;
    reply.value = data.reply;
    cache.set(key, { reply: reply.value, until: Date.now() + 60_000 });
    if (cache.size > 32) cache.delete(cache.keys().next().value!);
  } catch { /* A preview must not block navigation. */ }
}, { immediate: true });
</script>
<template>
  <div v-if="agent" class="result-preview">
    <small>{{ agent.provider }} · {{ agent.state.replace('_', ' ') }}<template v-if="thread?.diffStat"> · +{{ thread.diffStat.additions }} −{{ thread.diffStat.deletions }}</template></small>
    <div v-if="reply" class="preview-reply">{{ reply }}</div>
  </div>
</template>
<style scoped>
.result-preview { padding: 5px 8px; max-width: 280px; color: var(--fg-muted); }
.preview-reply { display: -webkit-box; -webkit-line-clamp: 4; -webkit-box-orient: vertical; overflow: hidden; white-space: normal; overflow-wrap: anywhere; font-size: 13px; line-height: 1.4; color: var(--fg); }
</style>
