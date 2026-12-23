<script setup lang="ts">
import { computed } from "vue";
import type { BotSystemEventCard } from "./bot-event-cards.ts";
import Icon from "./Icon.vue";

const props = defineProps<{
  card: BotSystemEventCard;
  compactionStatus?: "loading" | "completed";
  expanded: boolean;
}>();
const emit = defineEmits<{ toggle: [expanded: boolean] }>();

const compactTitle = computed(() => {
  if (props.card.kind !== "compact") return "";
  if (props.compactionStatus === "loading") return props.card.auto ? "Auto-compacting context…" : "Compacting context…";
  return props.card.auto ? "Auto-compacted context" : "Compacted context";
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
      <span class="bot-event-kicker">{{ card.auto ? "System" : "Command" }}</span>
      <span class="bot-event-sep" aria-hidden="true">·</span>
      <strong class="bot-event-title">{{ compactTitle }}</strong>
      <span v-if="compactionStatus === 'loading'" class="bot-event-pill is-running">
        <span class="bot-event-dot" aria-hidden="true"></span>Running
      </span>
      <span v-else-if="compactionStatus === 'completed'" class="bot-event-pill is-done">
        <Icon name="check" :size="11" />Done
      </span>
      <span class="bot-event-spacer"></span>
      <button
        v-if="card.instructions"
        type="button"
        class="bot-event-toggle"
        :aria-expanded="expanded"
        @click="emit('toggle', !expanded)"
      >
        <span>{{ expanded ? "Hide" : "Details" }}</span>
        <Icon name="chevron" :size="12" class="bot-event-chevron" :class="{ 'is-open': expanded }" />
      </button>
    </div>
    <div v-if="card.instructions && expanded" class="bot-event-body is-compact-body">
      <p class="bot-event-prompt">{{ card.instructions }}</p>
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
