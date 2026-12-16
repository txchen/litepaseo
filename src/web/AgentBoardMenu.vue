<script setup lang="ts">
import { onMounted, onUnmounted, ref } from "vue";
import { useMenu } from "./use-menu.ts";

const props = defineProps<{ at: { x: number; y: number }; actions: string[][] }>();
const emit = defineEmits<{ close: []; pick: [id: string] }>();
const element = ref<HTMLElement | null>(null);
const { position } = useMenu(element, props.at, () => emit("close"));
function onScroll(event: Event) {
  if (!element.value?.contains(event.target as Node)) emit("close");
}
onMounted(() => window.addEventListener("scroll", onScroll, true));
onUnmounted(() => window.removeEventListener("scroll", onScroll, true));
</script>

<template>
  <div ref="element" role="menu" class="menu board-menu" aria-label="Agent actions"
    :style="{ left: position.left + 'px', top: position.top + 'px', maxHeight: 'calc(100dvh - 16px)', overflow: 'auto' }">
    <button v-for="[id, label] in actions" :key="id" role="menuitem" :aria-keyshortcuts="id.length === 1 ? id.toUpperCase() : undefined" tabindex="-1" @click="emit('pick', id)">
      {{ label }}<kbd aria-hidden="true" v-if="id.length === 1">{{ id.toUpperCase() }}</kbd>
    </button>
  </div>
</template>

<style>
.board-menu kbd { margin-left: auto; font: inherit; color: var(--fg-muted); }
</style>
