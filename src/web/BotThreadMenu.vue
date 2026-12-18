<script setup lang="ts">
import { ref } from "vue";
import type { BotThread } from "../shared/wire.ts";
import Icon from "./Icon.vue";
import { useMenu } from "./use-menu.ts";

export type BotThreadAction = "pin" | "rename" | "auto-title" | "fork" | "labels" | "read" | "unread" | "select" | "archive" | "delete";
const props = defineProps<{ thread: BotThread; autoTitleReady: boolean; hasAgent: boolean; unread: boolean; at: { x: number; y: number } }>();
const emit = defineEmits<{ close: []; pick: [action: BotThreadAction, thread: BotThread] }>();
const element = ref<HTMLElement | null>(null);
const { position } = useMenu(element, props.at, () => emit("close"));
function pick(action: BotThreadAction) {
  emit("close");
  emit("pick", action, props.thread);
}
</script>

<template>
  <div ref="element" class="menu" role="menu" :aria-label="'Actions for ' + thread.title"
    :style="{ left: position.left + 'px', top: position.top + 'px' }">
    <div class="menu-title">{{ thread.title }}</div>
    <button role="menuitem" @click="pick('pin')"><Icon name="pin" :size="14" />{{ thread.pinned ? 'Unpin' : 'Pin' }}</button>
    <button role="menuitem" @click="pick('rename')"><Icon name="edit" :size="14" />Rename…</button>
    <button v-if="autoTitleReady" role="menuitem" :disabled="!hasAgent" @click="pick('auto-title')"><Icon name="sparkle" :size="14" />Auto-title</button>
    <button role="menuitem" :disabled="!hasAgent" @click="pick('fork')"><Icon name="branch" :size="14" />Fork…</button>
    <button role="menuitem" @click="pick('labels')"><Icon name="layers" :size="14" />Labels…</button>
    <button v-if="unread" role="menuitem" @click="pick('read')"><Icon name="check" :size="14" />Mark read</button>
    <button v-else role="menuitem" @click="pick('unread')"><Icon name="dot" :size="14" />Mark unread</button>
    <button role="menuitem" @click="pick('select')"><Icon name="list" :size="14" />Select multiple</button>
    <div class="menu-sep"></div>
    <button role="menuitem" @click="pick('archive')"><Icon name="archive" :size="14" />Archive</button>
    <button role="menuitem" class="menu-danger" @click="pick('delete')"><Icon name="trash" :size="14" />Delete</button>
  </div>
</template>

<style scoped>
.menu { max-width: calc(100vw - 16px); max-height: calc(100dvh - 16px); overflow: auto; }
</style>
