<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { citationHref, mailHref, draftCounts, type CodexBlock } from "./codex-blocks.ts";
import { normalizeToolPath, parseFileLink, type FileLinkContext } from "./timeline-display.ts";
import Icon from "./Icon.vue";

const props = defineProps<{
  base?: string; block: CodexBlock; final: boolean; fileContext?: FileLinkContext;
  renderBody: (text: string) => string; onAddToChat?: (text: string) => void;
}>();
const emit = defineEmits<{ decorate: [] }>();
onMounted(() => emit("decorate"));
const failedThumbnail = ref("");
const tone = ref(0);
const expanded = ref(false);
const copied = ref(false);
let copyTimer: ReturnType<typeof setTimeout> | undefined;
onBeforeUnmount(() => clearTimeout(copyTimer));
const draft = computed(() => props.block.type === "writing" ? props.block.tones[tone.value]?.body ?? props.block.tones[0].body : "");
const mail = computed(() => props.block.type === "writing" && props.block.kind === "Email" ? mailHref(draft.value, props.block.title) : "");
const thumbnail = computed(() => {
  const { block, base, fileContext } = props;
  if (block.type !== "file" || !base || !fileContext || !/\.(png|jpe?g|gif|webp|avif)$/i.test(block.file.path)) return "";
  const path = normalizeToolPath(block.file.path, fileContext.cwd || fileContext.workspace);
  return path && parseFileLink(citationHref(block.file, fileContext))?.kind === "open" ? base + "/image?path=" + encodeURIComponent(path) : "";
});
const long = computed(() => props.final && draft.value.split(/\r?\n/, 15).length > 14);
const collapsed = computed(() => long.value && !expanded.value);
const count = computed(() => {
  const { words, cjk } = draftCounts(draft.value);
  const wordLabel = `${words} ${words === 1 ? "word" : "words"}`;
  const cjkLabel = `${cjk} ${cjk === 1 ? "character" : "characters"}`;
  return cjk ? [words ? wordLabel : "", cjkLabel].filter(Boolean).join(" · ") : wordLabel;
});
const body = computed(() => props.renderBody(props.block.type === "code-comment" ? props.block.body : draft.value));
watch([body, collapsed], () => emit("decorate"), { flush: "post" });
function selectTone(index: number) {
  tone.value = index;
  expanded.value = false;
  copied.value = false;
}
async function copy() {
  try {
    await navigator.clipboard.writeText(draft.value);
    copied.value = true;
    clearTimeout(copyTimer);
    copyTimer = setTimeout(() => { copied.value = false; }, 1500);
  } catch { /* clipboard unavailable */ }
}
</script>

<template>
  <aside v-if="block.type === 'file'" class="extension-card extension-header codex-file">
    <a v-if="thumbnail && thumbnail !== failedThumbnail" class="tool-thumbnail" :href="thumbnail"
      target="_blank" rel="noopener noreferrer" aria-label="Open image preview">
      <img loading="lazy" :src="thumbnail" :alt="block.file.label" @error="failedThumbnail = thumbnail" />
    </a>
    <Icon v-else name="file" :size="15" />
    <a class="codex-file-link" :href="citationHref(block.file, fileContext)">{{ block.file.label }}</a>
    <span v-if="block.badge" class="extension-pill">{{ block.badge }}</span>
  </aside>
  <aside v-else-if="block.type === 'code-comment'" class="extension-card codex-comment">
    <div class="extension-header">
      <Icon name="file" :size="14" />
      <span class="extension-badge">Code review</span>
      <strong v-if="block.title" class="extension-title">{{ block.title }}</strong>
      <a class="codex-file-link" :href="citationHref(block.file, fileContext)">{{ block.file.label }}<template v-if="block.file.range">:{{ block.file.range.line }}<template v-if="block.file.range.end">–{{ block.file.range.end }}</template></template></a>
    </div>
    <div v-if="block.body" class="prose extension-body" v-html="body"></div>
  </aside>
  <aside v-else-if="block.type === 'writing'" class="extension-card codex-writing">
    <div class="extension-header">
      <span class="extension-badge">{{ block.kind }}</span>
      <strong v-if="block.title" class="extension-title">{{ block.title }}</strong>
      <a v-if="mail" class="extension-action" :href="mail">Open in Mail</a>
      <span class="extension-pill codex-count">{{ count }}</span>
      <button type="button" class="extension-action" @click="copy">{{ copied ? "Copied" : "Copy" }}</button>
    </div>
    <div v-if="block.tones.length > 1" class="codex-tones" role="group" aria-label="Draft tone">
      <button v-for="(variant, index) in block.tones" :key="index" type="button" class="extension-action"
        :aria-pressed="index === tone" @click="selectTone(index)">{{ variant.label }}</button>
    </div>
    <div class="codex-writing-disclosure" :class="{ collapsed }" :inert="collapsed || undefined">
      <div><div class="prose extension-body" v-html="body"></div></div>
    </div>
    <button v-if="long" type="button" class="extension-action codex-expand" :aria-expanded="!collapsed" @click="expanded = !expanded">
      {{ collapsed ? "Expand draft" : "Collapse draft" }}
    </button>
  </aside>
  <div v-else class="codex-followups" role="group" aria-label="Follow-up suggestions">
    <button v-for="(item, index) in block.items" :key="index" type="button" class="extension-action" :disabled="!onAddToChat"
      @click="onAddToChat?.(item.prompt)">{{ item.label }}</button>
  </div>
</template>
