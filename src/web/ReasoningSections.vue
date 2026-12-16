<script setup lang="ts">
import { computed } from "vue";
import { parseReasoning } from "./reasoning-format.ts";

const props = defineProps<{ thought: string }>();
const sections = computed(() => parseReasoning(props.thought));
</script>

<template>
  <section v-for="(section, n) in sections" :key="n" class="reasoning-section">
    <div v-if="section.title" class="reasoning-title">{{ section.title }}</div>
    <div v-if="section.body" class="reasoning-prose">{{ section.body }}</div>
  </section>
</template>
