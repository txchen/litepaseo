<script setup lang="ts">
import { ref } from "vue";
import type { BotSchedule, BotThread } from "../shared/wire.ts";
import { useDialog } from "./use-dialog.ts";

const props = defineProps<{
  title: string; operation: "archive" | "delete"; bound: BotSchedule[]; targets: BotThread[]; busy: boolean;
}>();
const emit = defineEmits<{ close: []; confirm: [retarget: string] }>();
const sheet = ref<HTMLElement | null>(null);
const retarget = ref("");
useDialog(sheet, () => emit("close"));
</script>

<template>
  <div class="overlay" @mousedown.self="emit('close')">
    <form ref="sheet" class="sheet sheet-small" role="dialog" aria-modal="true" aria-label="Bound schedules" tabindex="-1"
      @submit.prevent="emit('confirm', retarget)">
      <header class="sheet-head"><h2>{{ title }}</h2></header>
      <div class="sheet-body">
        <p>Active schedules: {{ bound.map(s => s.name).join(', ') }}</p>
        <label class="field"><span>Schedule action</span><select v-model="retarget">
          <option value="">Pause schedules</option>
          <option v-for="other in targets" :key="other.workspaceId" :value="other.workspaceId">Retarget to {{ other.title }}</option>
        </select></label>
        <p v-if="operation === 'delete'">This thread will also be hidden from Archived. The host keeps its history.</p>
      </div>
      <footer class="sheet-foot">
        <button type="button" class="btn" @click="emit('close')">Cancel</button>
        <button class="btn" :class="operation === 'delete' ? 'btn-danger' : 'btn-primary'"
          :disabled="busy || !!retarget && !props.targets.some(t => t.workspaceId === retarget)">{{ retarget ? 'Retarget' : 'Pause' }} schedules &amp; {{ operation }}</button>
      </footer>
    </form>
  </div>
</template>

<style scoped>
.sheet-body { grid-template-columns: minmax(0, 1fr); overflow-wrap: anywhere; }
.sheet-foot { flex-wrap: wrap; }
</style>
