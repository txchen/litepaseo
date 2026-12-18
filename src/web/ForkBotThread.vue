<script setup lang="ts">
import { ref } from "vue";
import type { BotThread } from "../shared/wire.ts";
import { useDialog } from "./use-dialog.ts";

const props = defineProps<{ thread: BotThread; itemCount: number; busy: boolean }>();
const emit = defineEmits<{ close: []; submit: [title: string, prompt: string] }>();
const title = ref(`Fork · ${props.thread.title}`.slice(0, 200)), prompt = ref("");
const sheet = ref<HTMLFormElement | null>(null), message = ref<HTMLTextAreaElement | null>(null);
function close() { if (!props.busy) emit("close"); }
useDialog(sheet, close, { initialFocus: () => message.value });
function submit() {
  if (!props.busy && title.value.trim() && prompt.value.trim()) emit("submit", title.value.trim(), prompt.value);
}
</script>

<template>
  <div class="overlay" @mousedown.self="close">
    <form ref="sheet" class="sheet sheet-small" role="dialog" aria-modal="true" aria-label="Fork Bot thread" tabindex="-1" @submit.prevent="submit">
      <header class="sheet-head"><h2>Fork Bot thread</h2></header>
      <div class="sheet-body">
        <p class="row-sub">Captured {{ itemCount }} conversation {{ itemCount === 1 ? 'item' : 'items' }}.</p>
        <label class="field"><span>Title</span><input v-model="title" required maxlength="200" /></label>
        <label class="field"><span>First message</span>
          <textarea ref="message" v-model="prompt" required maxlength="100000" rows="4" placeholder="What should the new thread do?"
            @keydown.meta.enter.prevent="submit" @keydown.ctrl.enter.prevent="submit"></textarea>
        </label>
      </div>
      <footer class="sheet-foot">
        <button type="button" class="btn btn-ghost" :disabled="busy" @click="close">Cancel</button>
        <button class="btn btn-primary" :disabled="busy || !title.trim() || !prompt.trim()">Fork thread</button>
      </footer>
    </form>
  </div>
</template>
