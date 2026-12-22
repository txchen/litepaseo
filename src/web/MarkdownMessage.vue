<script lang="ts">
import { markRaw, shallowRef, type Component, type ShallowRef } from "vue";

// Keep highlight.js out of the initial entry bundle until a conversation actually renders fenced code.
// Falls back to a plain synchronous <pre> while loading or if the lazy chunk fails to fetch.
const codeBlockComponent: ShallowRef<Component | null> = shallowRef(null);
let codeBlockPending: Promise<void> | null = null;

function setCodeBlock(comp: Component) {
  codeBlockComponent.value = markRaw(comp);
}

function ensureCodeBlock() {
  if (codeBlockPending || codeBlockComponent.value) return;
  codeBlockPending = import("./CodeBlock.vue")
    .then((mod) => setCodeBlock(mod.default))
    .catch(() => {
      codeBlockPending = null;
    });
}
</script>

<script setup lang="ts">
import { computed, provide, watch } from "vue";
import { parseMarkdownBlocks, type MarkdownBlock } from "./markdown-blocks.ts";
import { isDark } from "./theme.ts";

const props = defineProps<{ content: string; final: boolean }>();
provide("litepaseo-markdown-final", computed(() => props.final));

const blocks = shallowRef<MarkdownBlock[]>([]);
watch(
  [() => props.content, () => props.final],
  ([content, final]) => {
    const next = parseMarkdownBlocks(content, final, blocks.value);
    blocks.value = next;
    if (!codeBlockComponent.value && next.some((b) => b.kind === "code")) ensureCodeBlock();
  },
  { immediate: true },
);
</script>

<template>
  <div class="prose markdown-body" :class="{ dark: isDark }">
    <template v-for="(block, index) in blocks" :key="`${index}:${block.kind}`">
      <template v-if="block.kind === 'code'">
        <component :is="codeBlockComponent" v-if="codeBlockComponent" :node="block.node" />
        <pre v-else class="code"><code>{{ block.node.code.replace(/\n$/, "") }}</code></pre>
      </template>
      <div v-else class="md-block" v-html="block.html"></div>
    </template>
  </div>
</template>
