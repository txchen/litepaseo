<script setup lang="ts">
import { computed } from "vue";
import type { TimelineRow } from "../shared/wire.ts";
import type { TurnFooter } from "./timeline-time.ts";
import ProviderIcon from "./ProviderIcon.vue";
import Icon from "./Icon.vue";

const props = defineProps<{ meta?: TurnFooter; row: TimelineRow; copied: boolean; expanded: boolean }>();
const emit = defineEmits<{ copy: [messages: number[]]; toggle: [] }>();
const metrics = computed(() => props.meta?.metrics ?? props.row.turnMetrics ?? []);
const copyLabel = computed(() => props.copied ? "Copied" : "Copy turn");

function turnMetricsSummary(metrics: { label: string; value: string }[]) {
  const skip = new Set(["model", "elapsed"]);
  const picked = metrics.filter((m) => !skip.has(m.label.toLowerCase()));
  const priority = ["speed", "tokens", "cost", "cache"];
  const ordered = [
    ...priority.flatMap((p) => picked.filter((m) => m.label.toLowerCase().startsWith(p))),
    ...picked.filter((m) => !priority.some((p) => m.label.toLowerCase().startsWith(p))),
  ];
  return (ordered.length ? ordered : metrics).slice(0, 3).map((m) => m.value).join(" · ");
}
</script>

<template>
  <div class="turn-footer">
    <template v-if="meta">
      <button v-if="meta.messages.length" type="button" class="turn-item turn-copy"
        :aria-label="copyLabel" :title="copyLabel" @click="emit('copy', meta.messages)">
        <Icon :name="copied ? 'check' : 'copy'" :size="14" />{{ copied ? "Copied" : "Copy" }}
      </button>
      <span v-if="meta.model" class="turn-item" :title="'Model: ' + meta.model">
        <ProviderIcon :provider="row.provider" />{{ meta.model }}
      </span>
      <span class="turn-item" :title="'Finished ' + meta.fullAt"><Icon name="clock" :size="14" />{{ meta.at }}</span>
      <span v-if="meta.took" class="turn-item" :title="'Worked for ' + meta.took">
        <Icon name="hourglass" :size="14" />{{ meta.took }}
      </span>
    </template>
    <button v-if="metrics.length" type="button" class="turn-item turn-stats-btn" :aria-expanded="expanded"
      :title="metrics.map((m) => m.label + ': ' + m.value).join(' · ')" @click="emit('toggle')">
      <Icon name="gauge" :size="13" />{{ turnMetricsSummary(metrics) }}
    </button>
  </div>
  <div v-if="metrics.length && expanded" class="turn-metrics-card" role="region" aria-label="Turn stats">
    <div v-for="(m, mi) in metrics" :key="mi" class="turn-metric" :class="m.tone && 'is-' + m.tone">
      <span class="turn-metric-label">{{ m.label }}</span>
      <span class="turn-metric-value">{{ m.value }}</span>
    </div>
  </div>
</template>
