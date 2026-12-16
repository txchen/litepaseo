<script setup lang="ts">
import { computed, defineAsyncComponent, inject, onBeforeUnmount, ref, type ComputedRef } from "vue";
import { highlight, languageFor } from "./highlight.ts";
import { renderMarkdown } from "./markdown.ts";

// Markstream passes renderer options (loading, isDark, …) as extra attributes; keep them off the DOM.
defineOptions({ inheritAttrs: false });
const HtmlPreviewFrame = defineAsyncComponent(() => import("./HtmlPreviewFrame.vue"));
const props = defineProps<{ node: { language?: string; code?: string; raw?: string; diff?: boolean; loading?: boolean } }>();
const markdownFinal = inject<ComputedRef<boolean> | null>("litepaseo-markdown-final", null);
const tag = computed(() => props.node.diff ? "diff" : String(props.node.language ?? "").trim());
const language = computed(() => languageFor(tag.value));
const raw = computed(() => String(props.node.code ?? ""));
const code = computed(() => raw.value.replace(/\n$/, ""));
const streaming = computed(() => props.node.loading && !markdownFinal?.value);
const sandbox = computed(() => /^(html?|svg)$/i.test(tag.value));
const canPreview = computed(() => !streaming.value && (sandbox.value || /^(markdown|md|text|txt|plain)?$/i.test(tag.value)));
const wrapped = ref(false);
const preview = ref(false);
const showPreview = computed(() => canPreview.value && preview.value);
// Neither synchronous renderer runs while the fence is streaming.
const html = computed(() => streaming.value || showPreview.value ? null : highlight(code.value, language.value));
const previewHtml = computed(() => showPreview.value ? renderMarkdown(code.value) : "");
const copied = ref(false);
let timer: ReturnType<typeof setTimeout> | undefined;
onBeforeUnmount(() => clearTimeout(timer));
async function copy() {
  try {
    await navigator.clipboard.writeText(raw.value);
    copied.value = true;
    clearTimeout(timer);
    timer = setTimeout(() => { copied.value = false; }, 1500);
  } catch { /* clipboard unavailable */ }
}
</script>

<template>
  <div class="chat-code">
    <div class="chat-code-header">
      <span>{{ tag || "text" }}</span>
      <div class="chat-code-actions">
        <button v-if="canPreview" type="button" @click="preview = !preview">{{ showPreview ? "Raw" : "Preview" }}</button>
        <button type="button" :aria-pressed="wrapped" :disabled="showPreview" @click="wrapped = !wrapped">Wrap</button>
        <button type="button" @click="copy">{{ copied ? "Copied" : "Copy" }}</button>
      </div>
    </div>
    <HtmlPreviewFrame v-if="showPreview && sandbox" :title="`Preview of ${tag} code`" :html="code" :svg="/^svg$/i.test(tag)" />
    <div v-else-if="showPreview" class="chat-code-preview" v-html="previewHtml"></div>
    <pre v-else class="code" :class="{ 'is-wrapped': wrapped }" :data-language="language ?? undefined"><code v-if="html !== null" class="hljs" v-html="html"></code><code v-else>{{ code }}</code></pre>
  </div>
</template>
