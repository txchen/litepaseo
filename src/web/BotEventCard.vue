<script setup lang="ts">
import { computed } from "vue";
import { formatTokenCount, type BotSystemEventCard, type CompactionLinkState } from "./bot-event-cards.ts";
import { formatDuration } from "./timeline-time.ts";
import Icon from "./Icon.vue";

const props = defineProps<{
  card: BotSystemEventCard;
  compactionState?: CompactionLinkState;
  expanded: boolean;
}>();
const emit = defineEmits<{ toggle: [expanded: boolean] }>();

const compactionStatus = computed(() => props.compactionState?.status);

const compactTitle = computed(() => {
  if (props.card.kind !== "compact") return "";
  if (compactionStatus.value === "loading") return props.card.auto ? "Auto-compacting" : "Compacting";
  return props.card.auto ? "Auto-compacted" : "Compacted";
});

const compactDuration = computed(() => {
  if (props.card.kind !== "compact") return "";
  const ms = props.compactionState?.durationMs ?? props.card.durationMs;
  return ms && ms >= 1000 ? formatDuration(ms) : "";
});

const compactTokens = computed(() => {
  if (props.card.kind !== "compact" || !props.card.contextBefore) return null;
  const before = props.card.contextBefore;
  const after = props.card.contextAfter;
  const max = props.card.contextMax;
  const limit = props.card.threshold;
  if (after != null && after > 0 && after < before) {
    const savedPct = Math.round(((before - after) / before) * 100);
    return {
      text: `${formatTokenCount(before)} → ${formatTokenCount(after)}`,
      saved: `−${savedPct}%`,
      limit: limit ? `limit ${formatTokenCount(limit)}` : "",
      title: `Compacted from ${before.toLocaleString()} to ${after.toLocaleString()} tokens (−${savedPct}%)${limit ? ` · trigger limit ${formatTokenCount(limit)}` : ""}`,
    };
  }
  return {
    text: max ? `${formatTokenCount(before)} / ${formatTokenCount(max)}` : formatTokenCount(before),
    saved: "",
    limit: limit ? `limit ${formatTokenCount(limit)}` : "",
    title: `Triggered at ${before.toLocaleString()}${max ? ` / ${max.toLocaleString()}` : ""} tokens${limit ? ` (limit ${formatTokenCount(limit)})` : ""} · post-compaction size updates on next reply`,
  };
});

const scheduleTone = computed(() => {
  if (props.card.kind !== "schedule") return "neutral";
  switch (props.card.outcome) {
    case "completed": return "success";
    case "failed": return "danger";
    case "uncertain": return "warn";
    default: return "info";
  }
});

const scheduleOutcomeLabel = computed(() => {
  if (props.card.kind !== "schedule" || !props.card.outcome) return "";
  return props.card.outcome.replaceAll("_", " ");
});

const scheduleDuration = computed(() => {
  if (props.card.kind !== "schedule" || !props.card.durationMs || props.card.durationMs < 1000) return "";
  return formatDuration(props.card.durationMs);
});

const scheduleExpandable = computed(() =>
  props.card.kind === "schedule"
  && (props.card.prompt.length > props.card.preview.length || props.card.prompt.includes("\n")),
);
</script>

<template>
  <article
    v-if="card.kind === 'compact'"
    class="bot-event-card is-compact"
    :class="{ 'is-loading': compactionStatus === 'loading' }"
    :aria-label="compactTitle"
  >
    <div class="bot-event-bar">
      <span class="bot-event-icon" aria-hidden="true">
        <Icon name="layers" :size="14" />
      </span>
      <strong class="bot-event-title">{{ compactTitle }}</strong>
      <template v-if="compactTokens">
        <span class="bot-event-chip is-mono" :title="compactTokens.title">{{ compactTokens.text }}</span>
        <span v-if="compactTokens.saved" class="bot-event-pill is-done">{{ compactTokens.saved }}</span>
        <span v-if="compactTokens.limit" class="bot-event-meta">{{ compactTokens.limit }}</span>
      </template>
      <span v-if="compactDuration" class="bot-event-meta is-mono" title="Compaction duration">{{ compactDuration }}</span>
      <span class="bot-event-spacer"></span>
      <span v-if="compactionStatus === 'loading'" class="bot-event-pill is-running">
        <span class="bot-event-dot" aria-hidden="true"></span>Running
      </span>
      <span v-else-if="compactionStatus === 'completed' && !compactTokens?.saved" class="bot-event-pill is-done">
        <Icon name="check" :size="11" />Done
      </span>
      <button
        v-if="card.customInstructions"
        type="button"
        class="bot-event-toggle"
        :aria-expanded="expanded"
        @click="emit('toggle', !expanded)"
      >
        <span>{{ expanded ? "Hide" : "Focus" }}</span>
        <Icon name="chevron" :size="12" class="bot-event-chevron" :class="{ 'is-open': expanded }" />
      </button>
    </div>
    <div v-if="card.customInstructions && expanded" class="bot-event-body is-compact-body">
      <p class="bot-event-prompt">{{ card.customInstructions }}</p>
    </div>
  </article>

  <article
    v-else
    class="bot-event-card is-schedule"
    :class="'bot-event-tone-' + scheduleTone"
    :aria-label="card.name ? `Scheduled run: ${card.name}` : 'Scheduled run'"
  >
    <header class="bot-event-header">
      <span class="bot-event-icon" aria-hidden="true">
        <Icon name="clock" :size="15" />
      </span>
      <div class="bot-event-heading">
        <div class="bot-event-title-row">
          <span class="bot-event-kicker">Scheduled</span>
          <template v-if="card.name">
            <span class="bot-event-sep" aria-hidden="true">·</span>
            <strong class="bot-event-title">{{ card.name }}</strong>
          </template>
          <span v-if="card.cadence" class="bot-event-chip">{{ card.cadence }}</span>
          <span v-if="scheduleDuration" class="bot-event-meta is-mono">{{ scheduleDuration }}</span>
        </div>
        <p v-if="!expanded && card.preview" class="bot-event-preview" :title="card.prompt">{{ card.preview }}</p>
      </div>
      <div class="bot-event-end">
        <span v-if="scheduleOutcomeLabel" class="bot-event-status" :class="'bot-event-tone-' + scheduleTone">
          <span class="bot-event-dot" aria-hidden="true"></span>
          <span>{{ scheduleOutcomeLabel }}</span>
        </span>
        <button
          v-if="scheduleExpandable"
          type="button"
          class="bot-event-toggle"
          :aria-expanded="expanded"
          @click="emit('toggle', !expanded)"
        >
          <span>{{ expanded ? "Less" : "Prompt" }}</span>
          <Icon name="chevron" :size="12" class="bot-event-chevron" :class="{ 'is-open': expanded }" />
        </button>
      </div>
    </header>
    <div v-if="expanded && card.prompt" class="bot-event-body">
      <p class="bot-event-prompt">{{ card.prompt }}</p>
    </div>
  </article>
</template>
