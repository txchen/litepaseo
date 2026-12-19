<script setup lang="ts">
import { computed, inject, ref, shallowRef, watch } from "vue";
import type { BotDispatchEvent } from "../shared/wire.ts";
import DispatchCard from "./DispatchCard.vue";
import { dispatchSnapshotCard } from "./dispatch-updates.ts";
import { TIMELINE_CONTEXT } from "./timeline-display.ts";

const props = defineProps<{
  eventId?: string;
  messageId?: string;
  source: string;
  expanded: boolean;
  renderBody: (text: string) => string;
}>();
const emit = defineEmits<{ toggle: [expanded: boolean] }>();
const context = inject(TIMELINE_CONTEXT, null);
const event = shallowRef<BotDispatchEvent>();
const loading = ref(false);
const failed = ref(false);

const lookupKey = computed(() =>
  context?.value.loadDispatchEvent && props.eventId && props.messageId
    ? `${context.value.session ?? ""}\n${props.eventId}\n${props.messageId}`
    : "",
);
watch([lookupKey, () => props.expanded], async ([key, expanded], [previousKey], onCleanup) => {
  if (key !== previousKey) event.value = undefined;
  loading.value = failed.value = false;
  const load = context?.value.loadDispatchEvent;
  const id = props.eventId;
  const messageId = props.messageId;
  if (!key || !load || !id || !messageId) return;
  if (event.value && (!expanded || event.value.kind === "check_in" || event.value.attempts.every(a => a.reportExcerpt !== undefined))) return;
  let current = true;
  onCleanup(() => { current = false; });
  loading.value = true;
  try {
    const result = await load(id, messageId, expanded);
    if (current && result.id === id && result.messageId === messageId) event.value = result;
  } catch {
    if (current) failed.value = true;
  } finally {
    if (current) loading.value = false;
  }
}, { immediate: true });
</script>

<template>
  <template v-if="event">
    <DispatchCard v-for="attempt in event.attempts" :key="attempt.dispatchId" :attempt="attempt"
      :card="dispatchSnapshotCard(event.kind, attempt)" :expanded="expanded" :render-body="renderBody" />
    <button v-if="event.kind === 'update'" type="button" class="dispatch-toggle" :aria-expanded="expanded" @click="emit('toggle', !expanded)">
      {{ expanded ? 'Hide worker reports' : 'Show worker reports' }}
    </button>
    <span v-if="expanded && loading" class="subtle">Loading reports…</span>
    <span v-else-if="expanded && failed" class="subtle">Reports unavailable. Collapse and reopen to retry.</span>
  </template>
  <div v-else class="dispatch-card dispatch-card-body">
    <strong class="dispatch-kicker">{{ loading ? 'Verifying dispatch event…' : 'Historical / Unverified' }}</strong>
    <pre class="tool-pre">{{ source }}</pre>
  </div>
</template>
