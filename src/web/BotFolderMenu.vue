<script setup lang="ts">
import { ref } from "vue";
import type { BotFolder } from "../shared/wire.ts";
import Icon from "./Icon.vue";
import { useMenu } from "./use-menu.ts";

export type BotFolderAction = "new-thread" | "move-up" | "move-down" | "rename" | "delete";
const props = defineProps<{
  folder: BotFolder;
  canMoveUp: boolean;
  canMoveDown: boolean;
  at: { x: number; y: number };
}>();
const emit = defineEmits<{ close: []; pick: [action: BotFolderAction, folder: BotFolder] }>();
const element = ref<HTMLElement | null>(null);
const { position } = useMenu(element, props.at, () => emit("close"));
function pick(action: BotFolderAction) {
  emit("close");
  emit("pick", action, props.folder);
}
</script>

<template>
  <div ref="element" class="menu" role="menu" :aria-label="'Actions for folder ' + folder.name"
    :style="{ left: position.left + 'px', top: position.top + 'px' }">
    <div class="menu-title">{{ folder.name }}</div>
    <button role="menuitem" @click="pick('new-thread')"><Icon name="plus" :size="14" />New thread here</button>
    <button v-if="canMoveUp" role="menuitem" @click="pick('move-up')"><Icon name="arrow-up" :size="14" />Move up</button>
    <button v-if="canMoveDown" role="menuitem" @click="pick('move-down')"><Icon name="arrow-down" :size="14" />Move down</button>
    <button role="menuitem" @click="pick('rename')"><Icon name="edit" :size="14" />Rename…</button>
    <div class="menu-sep"></div>
    <button role="menuitem" class="menu-danger" @click="pick('delete')"><Icon name="trash" :size="14" />Delete folder</button>
  </div>
</template>

<style scoped>
.menu { max-width: calc(100vw - 16px); max-height: calc(100dvh - 16px); overflow: auto; }
</style>
