<script setup lang="ts">
import { ref } from "vue";
import Icon from "./Icon.vue";
import type { SystemEnvelope } from "./system-envelopes.ts";

defineProps<{ notice: SystemEnvelope; renderBody: (text: string) => string }>();
const emit = defineEmits<{ decorate: [] }>();
const open = ref(false);
function toggle(event: Event) {
  open.value = (event.currentTarget as HTMLDetailsElement).open;
  if (open.value) emit("decorate");
}
</script>

<template>
  <details class="extension-card system-notice-card" @toggle="toggle">
    <summary class="extension-header">
      <Icon name="bell" :size="14" />
      <span class="extension-badge">{{ notice.label }}</span>
      <strong v-if="notice.title" class="extension-title">{{ notice.title }}</strong>
      <span v-for="pill in notice.metadata" :key="pill.label" class="extension-pill" :title="pill.label">{{ pill.value }}</span>
    </summary>
    <div v-if="open && notice.body" class="prose extension-body" v-html="renderBody(notice.body)"></div>
  </details>
</template>
