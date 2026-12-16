<script setup lang="ts">
import { computed } from "vue";
import { highlightParts } from "./agent-board.ts";
const props = defineProps<{ text: string; query: string }>();
const parts = computed(() => highlightParts(props.text, props.query));
</script>

<template>
  <template v-for="(part, i) in parts" :key="i"><mark v-if="i % 2">{{ part }}</mark><template v-else>{{ part }}</template></template>
</template>

<style scoped>
mark { background: #ffe391; color: #251800; }
</style>
