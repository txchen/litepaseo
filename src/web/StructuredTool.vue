<script setup lang="ts">
import { computed, ref, watch } from "vue";
import type { TimelineItem } from "../shared/wire.ts";
import { questionHistory } from "./question-history.ts";
import { clipDetail, type TodoEntry } from "./block-content.ts";
import TodoChecklist from "./TodoChecklist.vue";

const props = defineProps<{ item: TimelineItem; steps: TodoEntry[] }>();
const error = computed(() => {
  const value = props.item.error;
  return value ? clipDetail(typeof value === "string" ? value : JSON.stringify(value, null, 2)) : "";
});
const questions = computed(() => questionHistory(props.item));
const index = ref(0);
const raw = ref(false);
const question = computed(() => questions.value[index.value]);
watch(() => props.item, () => { index.value = 0; raw.value = false; });
</script>
<template>
  <section class="history">
    <div class="extension-header">
      <template v-if="questions.length > 1 && !raw">
        <button type="button" class="extension-action" :disabled="!index" @click="index--">Prev</button>
        {{ index + 1 }} / {{ questions.length }}
        <button type="button" class="extension-action" :disabled="index >= questions.length - 1" @click="index++">Next</button>
      </template>
      <button type="button" v-if="steps.length || question" class="extension-action" :aria-pressed="raw" @click="raw = !raw">Raw</button>
    </div>
    <pre v-if="raw || (!steps.length && !question)" class="tool-pre">{{ clipDetail(JSON.stringify(item, null, 2)) }}</pre>
    <TodoChecklist v-else-if="steps.length" :todo="{ items: steps, title: 'Steps', completed: steps.filter(s => s.completed).length }" />
    <div v-else-if="question" aria-live="polite">
      <small>{{ question.header }}</small>
      <div><strong>{{ question.prompt }}</strong></div>
      <div v-for="(o,i) in question.options" :key="i" :class="{ chosen: o.selected }">{{ o.selected ? '✓ ' : '' }}{{ o.label }} <small>{{ o.description }}</small></div>
      <p v-if="question.custom">Answer · {{ question.custom }}</p>
    </div>
    <pre v-if="error && !raw && (steps.length || question)" class="tool-pre tool-error">{{ error }}</pre>
  </section>
</template>
<style scoped>
.history { overflow-wrap: anywhere; line-height: 1.7; }
.chosen { background: var(--selected); font-weight: 600; border-radius: 5px; }
</style>
