<script lang="ts">
import { defineAsyncComponent } from "vue";
const StructuredTool = defineAsyncComponent(() => import("./StructuredTool.vue"));
</script>

<script setup lang="ts">
import { ref, watch } from "vue";
import type { toolContent } from "./block-content.ts";
const props = defineProps<{ detail: ReturnType<typeof toolContent> }>();
const missing = ref(false);
watch(() => props.detail.image, () => { missing.value = false; });
</script>

<template>
  <StructuredTool v-if="detail.structured" :item="detail.structured" :steps="detail.steps" />
  <template v-else>
    <a v-if="detail.image && !missing" :href="detail.image" target="_blank" rel="noopener noreferrer" class="tool-thumbnail" aria-label="Open image preview">
      <img :src="detail.image" :alt="detail.imagePath ?? 'Read image'" loading="lazy" decoding="async" @error="missing = true" />
    </a>
    <p v-if="missing" class="tool-exit">Image unavailable</p>
    <pre v-if="detail.command" class="tool-pre tool-command"><span class="tool-prompt">$</span> {{ detail.command }}</pre>
    <pre v-if="detail.diff.length" class="tool-pre tool-diff"><span v-for="(line, n) in detail.diff" :key="n" :class="line.kind && 'diff-' + line.kind">{{ line.text }}
</span><span v-if="detail.diffMore" class="diff-hunk">… {{ detail.diffMore }} more lines</span></pre>
    <pre v-if="detail.input" class="tool-pre">{{ detail.input }}</pre>
    <pre v-if="detail.output" class="tool-pre tool-output">{{ detail.output }}</pre>
    <pre v-if="detail.error" class="tool-pre tool-error">{{ detail.error }}</pre>
    <p v-if="detail.exitCode !== null && !detail.error" class="tool-exit">exit {{ detail.exitCode }}</p>
    <p v-if="!detail.image && !detail.command && !detail.diff.length && !detail.input && !detail.output && !detail.error && detail.exitCode === null" class="tool-exit">No output</p>
  </template>
</template>
