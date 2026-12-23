<script setup lang="ts">
import { nextTick, onMounted, ref } from "vue";
import type { BotFolder } from "../shared/wire.ts";
import Icon from "./Icon.vue";
import { useDialog } from "./use-dialog.ts";

const props = defineProps<{ folder?: BotFolder | null; busy: boolean }>();
const emit = defineEmits<{ close: []; save: [name: string] }>();
const value = ref(props.folder?.name ?? "");
const input = ref<HTMLInputElement | null>(null);
const sheet = ref<HTMLElement | null>(null);
useDialog(sheet, () => { if (!props.busy) emit("close"); });
onMounted(() => nextTick(() => {
  input.value?.focus();
  input.value?.select();
}));
function submit() {
  const name = value.value.trim();
  if (!props.busy && name) emit("save", name);
}
</script>

<template>
  <div class="overlay" @mousedown.self="!busy && emit('close')">
    <form ref="sheet" class="sheet sheet-small" role="dialog" aria-modal="true"
      :aria-label="folder ? 'Rename folder' : 'New folder'" tabindex="-1" @submit.prevent="submit">
      <header class="sheet-head">
        <h2>{{ folder ? "Rename folder" : "New folder" }}</h2>
        <button type="button" class="icon-btn" aria-label="Close" :disabled="busy" @click="emit('close')"><Icon name="close" :size="16" /></button>
      </header>
      <div class="sheet-body">
        <label class="field">
          <span>Folder name</span>
          <input ref="input" v-model="value" maxlength="80" placeholder="e.g. Games, Tools, Ops…" required />
        </label>
      </div>
      <footer class="sheet-foot">
        <button type="button" class="btn btn-ghost" :disabled="busy" @click="emit('close')">Cancel</button>
        <button class="btn btn-primary" :disabled="busy || !value.trim()">{{ folder ? "Save" : "Create" }}</button>
      </footer>
    </form>
  </div>
</template>
