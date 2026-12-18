<script setup lang="ts">
import { nextTick, onMounted, ref } from "vue";
import type { BotThread, WorkspaceSummary } from "../shared/wire.ts";
import Icon from "./Icon.vue";
import { useDialog } from "./use-dialog.ts";

const props = defineProps<{ thread: WorkspaceSummary | BotThread; busy: boolean; autoTitleReady?: boolean }>();
/** null resets to the name Paseo derives from the branch or directory. */
const emit = defineEmits<{ close: []; autoTitle: []; save: [title: string | null] }>();
const workspace = "workspaceId" in props.thread ? null : props.thread;
const value = ref(props.thread.title ?? workspace?.name ?? "");
const input = ref<HTMLInputElement | null>(null);
const sheet = ref<HTMLElement | null>(null);
useDialog(sheet, () => emit("close"));
onMounted(() =>
  nextTick(() => {
    input.value?.focus();
    input.value?.select();
  }),
);
function save() {
  const title = value.value.trim();
  if (title || workspace) emit("save", title || null);
}
</script>

<template>
  <div class="overlay" @mousedown.self="!busy && emit('close')">
    <form ref="sheet" class="sheet sheet-small" role="dialog" aria-modal="true" aria-label="Rename thread" tabindex="-1" @submit.prevent="save">
      <header class="sheet-head">
        <h2>Rename thread</h2>
        <button type="button" class="icon-btn" aria-label="Close" @click="emit('close')"><Icon name="close" :size="16" /></button>
      </header>
      <div class="sheet-body">
        <label class="field">
          <span>Name</span>
          <input ref="input" v-model="value" maxlength="200" :placeholder="workspace?.name" />
        </label>
        <p v-if="workspace" class="row-sub">{{ workspace.project }}{{ workspace.branch ? " · " + workspace.branch : "" }}</p>
      </div>
      <footer class="sheet-foot">
        <button v-if="autoTitleReady" type="button" class="btn btn-ghost sheet-reset" :disabled="busy" @click="emit('autoTitle')">
          <Icon name="sparkle" :size="14" />Auto-title
        </button>
        <button v-if="workspace?.title" type="button" class="btn btn-ghost sheet-reset" :disabled="busy" @click="emit('save', null)">
          Reset to default
        </button>
        <button type="button" class="btn btn-ghost" :disabled="busy" @click="emit('close')">Cancel</button>
        <button class="btn btn-primary" :disabled="busy || !value.trim()">Save</button>
      </footer>
    </form>
  </div>
</template>
