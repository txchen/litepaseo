<script setup lang="ts">
import { computed, defineAsyncComponent, inject, nextTick, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, watch, type ShallowRef } from "vue";
import type { TimelineRow } from "../shared/wire.ts";
import { renderMarkdown } from "./markdown.ts";
import { loadMarkstream, markstream } from "./markstream-loader.ts";
import { attachQuoteCopyButtons } from "./paste-links.ts";
import { attachTableTools } from "./table-tools.ts";
import { TIMELINE_CONTEXT, formatFullTimestamp, formatMessageTimestamp, rewriteFileLinks, rewriteImageSources, rewriteIssueLinks, rewriteMessageImages, type FileLinkContext } from "./timeline-display.ts";
import { plainUserMessageText, splitAssistantContent, splitUserSystemEnvelopes } from "./structured-content.ts";
import { rewriteCodexCitations } from "./codex-blocks.ts";
import { clipDetail, todoContent, toolContent } from "./block-content.ts";
import { disclosures } from "./disclosure-store.ts";
import { liveHeadline, parseReasoning } from "./reasoning-format.ts";
import { summarizeToolGroup, toolStepIndex } from "./tool-grouping.ts";
import Icon from "./Icon.vue";
import PluginRow from "./PluginRow.vue";
import RewindMenu from "./RewindMenu.vue";
import ToolDetailsContent from "./ToolDetailsContent.vue";
import StepPager from "./StepPager.vue";
import TodoChecklist from "./TodoChecklist.vue";
import ReasoningSectionBody from "./ReasoningSectionBody.vue";
import CodexBlockCard from "./CodexBlockCard.vue";
import SystemNoticeCard from "./SystemNoticeCard.vue";
import { prefs } from "./preferences.ts";
import type { RewindMode } from "../shared/wire.ts";

const GenUiCard = defineAsyncComponent(() => import("./GenUiCard.vue"));

// Receives the row's own ref: only this component re-renders when the row changes.
const props = defineProps<{
  entry: ShallowRef<TimelineRow>;
  members?: ShallowRef<TimelineRow>[];
  final: boolean;
  disclosureScope?: string;
  pinned?: boolean;
  onOpenDetails?: (seq: number, step: number, trigger: HTMLElement) => void;
  onTogglePin?: () => void;
  onAddToChat?: (text: string) => void;
  onSendToChat?: (text: string) => void;
}>();
const context = inject(TIMELINE_CONTEXT, null);
const row = computed(() => props.entry.value);
const item = computed(() => row.value.item as Record<string, any>);
const members = computed(() => props.members?.map((member) => member.value) ?? [row.value]);
const step = ref(0);
const manualStep = ref(false);
const index = computed(() => toolStepIndex(step.value, members.value.length));
function setStep(next: number) {
  manualStep.value = true;
  step.value = next;
}
const tool = computed(() => item.value.type === "tool_call" ? summarizeToolGroup(members.value, context?.value.cwd) : null);
const disclosureMembers = computed(() => members.value.map((member) => ({
  key: `${props.disclosureScope ?? context?.value.session ?? context?.value.base}:${member.item.callId || member.seqStart}`,
  failed: member.item.status === "failed",
})));
const disclosureVersion = ref(0);
const open = computed(() => {
  disclosureVersion.value;
  return disclosureMembers.value.some(({ key, failed }) => disclosures.get(key) ??
    (item.value.type === "reasoning" ? prefs.autoExpandReasoning : prefs.autoExpandFailedTools && failed));
});
watch(
  [open, () => disclosureMembers.value.map((m) => m.failed).join(",")],
  ([isOpen]) => {
    if (!isOpen || manualStep.value || members.value.length <= 1) return;
    const failedIndex = disclosureMembers.value.findLastIndex((m) => m.failed);
    if (failedIndex >= 0) step.value = failedIndex;
  },
  { immediate: true },
);
function toggleInline() {
  const next = !open.value;
  for (const { key } of disclosureMembers.value) disclosures.set(key, next);
  disclosureVersion.value++;
}
const rawOpen = ref(false);

const fileContext = computed<FileLinkContext | undefined>(() => {
  const ctx = context?.value;
  return ctx?.session ? { session: ctx.session, cwd: ctx.cwd, workspace: ctx.workspace ?? ctx.cwd, localHost: ctx.localHost } : undefined;
});
function rewriteAssistant(source: string) {
  const links = fileContext.value;
  const text = rewriteCodexCitations(source, links);
  const ctx = context?.value;
  if (!ctx) return rewriteIssueLinks(text);
  if (!links) return rewriteIssueLinks(rewriteImageSources(text, ctx.base));
  return rewriteIssueLinks(rewriteFileLinks(rewriteMessageImages(text, ctx.base, links), links));
}
const userSegments = computed(() =>
  item.value.type === "user_message" ? splitUserSystemEnvelopes(String(item.value.text ?? "")) : null,
);
const assistantContent = computed(() => {
  if (item.value.type !== "assistant_message") return "";
  const source = String(item.value.text ?? "");
  const segments = splitAssistantContent(source);
  return segments ? segments.map((segment) =>
    segment.type === "markdown" ? { ...segment, text: rewriteAssistant(segment.text) } : segment,
  ) : rewriteAssistant(source);
});
const renderBody = (text: string) => renderMarkdown(rewriteAssistant(text));
const assistantEl = ref<HTMLElement | null>(null);
let tables: ReturnType<typeof attachTableTools>;
let decorating = true;
function decorateMarkdown() {
  if (item.value.type !== "assistant_message" && !tables) return;
  void nextTick(() => {
    if (!decorating) return;
    const el = assistantEl.value;
    if (!el) {
      tables?.destroy();
      tables = undefined;
      return;
    }
    attachQuoteCopyButtons(el);
    tables = attachTableTools(el, { onAddToChat: props.onAddToChat });
  });
}
onMounted(decorateMarkdown);
onActivated(() => {
  if (decorating) return;
  decorating = true;
  decorateMarkdown();
});
onDeactivated(() => {
  decorating = false;
  // Retain the wrapper and its height so KeepAlive restores the same scroll anchor.
  tables?.dismiss();
});
onBeforeUnmount(() => {
  decorating = false;
  tables?.destroy();
});
watch([assistantEl, assistantContent, markstream, () => props.final], decorateMarkdown);
// Markstream arrives asynchronously; until then the built-in renderer (escapes all input,
// only http(s)/mailto links and this app's own images) shows the same message.
const fallbackHtml = computed(() =>
  !markstream.value && typeof assistantContent.value === "string" ? renderMarkdown(assistantContent.value) : "",
);
if (!markstream.value && item.value.type === "assistant_message") void loadMarkstream();

/** The provider subagent this tool call started, when the provider reported one. */
const subagent = computed(() => {
  const i = item.value;
  if (tool.value?.kind !== "sub_agent" || typeof i.callId !== "string") return null;
  return context?.value.subagents?.value.find((s) => s.toolCallId === i.callId) ?? null;
});
const openSubagent = (event: Event) => {
  event.preventDefault();
  if (subagent.value) context?.value.openSubagent?.(subagent.value.id);
};
const thought = computed(() => String(item.value.text ?? ""));
const headline = computed(() => item.value.type === "reasoning" ? liveHeadline(thought.value, !props.final) : "");
const headlineClipped = ref(false);
function measureHeadline(event: Event) {
  const text = (event.currentTarget as HTMLElement).querySelector<HTMLElement>(".line-text");
  headlineClipped.value = !!text && text.scrollWidth > text.clientWidth + 1;
}
const reasoningMore = computed(() => thought.value.trim().length > headline.value.length + 4);
const expandable = computed(() => reasoningMore.value || headlineClipped.value || open.value);
let pointer = "";
function rememberPointer(event: PointerEvent) {
  pointer = event.pointerType;
}
function touchesDetails(event: MouseEvent) {
  return props.onOpenDetails && prefs.touchOpenBlockDetails && event.detail > 0 &&
    ((event as PointerEvent).pointerType || pointer) === "touch";
}
function openDetails(event: MouseEvent) {
  props.onOpenDetails?.(row.value.seqStart, index.value, event.currentTarget as HTMLElement);
}
function onSummaryClick(event: MouseEvent) {
  event.preventDefault();
  const leading = (event.target as Element).closest(".line-icon");
  if (!leading && touchesDetails(event)) return openDetails(event);
  if (item.value.type === "reasoning") {
    measureHeadline(event);
    if (!expandable.value && !leading) return;
  }
  toggleInline();
}
function onTodoClick(event: MouseEvent) {
  if (touchesDetails(event)) openDetails(event);
}
const sections = computed(() => open.value ? parseReasoning(thought.value) : []);
// The work for a body (or its thumbnail) only starts when that disclosure is open.
const detail = computed(() => {
  if (!open.value || !tool.value) return null;
  const ctx = context?.value;
  return toolContent(members.value[index.value].item, tool.value.kind, ctx?.base, ctx?.cwd);
});
const todo = computed(() => todoContent(row.value.item));
const raw = computed(() => rawOpen.value ? clipDetail(JSON.stringify(item.value, null, 2)) : "");
const label = computed(() => String(item.value.type).replaceAll("_", " "));
// User messages: time, rewind (when the provider supports it) and copy, shown on hover.
const userTime = computed(() => {
  if (item.value.type !== "user_message") return "";
  const at = Date.parse(row.value.timestamp);
  return Number.isFinite(at) ? formatMessageTimestamp(new Date(at)) : "";
});
const userFullTime = computed(() => {
  if (item.value.type !== "user_message") return "";
  const at = Date.parse(row.value.timestamp);
  return Number.isFinite(at) ? formatFullTimestamp(new Date(at)) : "";
});
const rewindModes = computed(() =>
  item.value.type === "user_message" && typeof item.value.messageId === "string" ? context?.value.rewindModes ?? [] : []);
const rewindBusy = computed(() => !!context?.value.rewinding?.value);
const rewind = (mode: RewindMode) => context?.value.rewind?.(String(item.value.messageId), plainUserMessageText(String(item.value.text ?? "")), mode);
/** Attached images: same-origin paths (the server's image routes) or web links, never javascript:, data: or protocol-relative URLs. */
const SAFE_IMAGE_URL = /^(\/(?![/\\])|https?:\/\/)/i;
const userImages = computed<string[]>(() =>
  Array.isArray(item.value.imageUrls) ? item.value.imageUrls.filter((url: unknown): url is string => typeof url === "string" && SAFE_IMAGE_URL.test(url)) : []);
const copied = ref(false);
let copiedTimer: ReturnType<typeof setTimeout> | undefined;
onBeforeUnmount(() => clearTimeout(copiedTimer));
async function copyMessage() {
  try {
    await navigator.clipboard.writeText(plainUserMessageText(String(item.value.text ?? "")));
    copied.value = true;
    clearTimeout(copiedTimer);
    copiedTimer = setTimeout(() => (copied.value = false), 1500);
  } catch {
    /* clipboard denied */
  }
}
</script>

<template>
  <div v-if="item.type === 'user_message'" class="row row-user">
    <template v-if="userSegments">
      <div class="assistant-segments">
        <div v-if="userImages.length" class="bubble" tabindex="-1"><div class="user-images">
          <a v-for="(url, index) in userImages" :key="url" :href="url" target="_blank" rel="noopener noreferrer" >
            <img :src="url" :alt="`Attached image ${Number(index) + 1}`" loading="lazy" />
          </a>
        </div></div>
        <template v-for="(segment, index) in userSegments" :key="index">
          <SystemNoticeCard v-if="segment.type === 'system'" :notice="segment" :render-body="renderBody" />
          <div v-else class="bubble" tabindex="-1">{{ segment.text }}</div>
        </template>
      </div>
    </template>
    <div v-else class="bubble" tabindex="-1"><div v-if="userImages.length" class="user-images">
      <a v-for="(url, index) in userImages" :key="url" :href="url" target="_blank" rel="noopener noreferrer" >
        <img :src="url" :alt="`Attached image ${Number(index) + 1}`" loading="lazy" />
      </a>
    </div>{{ item.text }}</div>
    <div class="user-actions">
      <span v-if="userTime" class="user-time" :title="userFullTime">{{ userTime }}</span>
      <RewindMenu v-if="rewindModes.length" :modes="rewindModes" :busy="rewindBusy" @rewind="rewind" />
      <button type="button" class="icon-btn" :aria-label="copied ? 'Copied' : 'Copy message'" :title="copied ? 'Copied' : 'Copy message'" @click="copyMessage">
        <Icon :name="copied ? 'check' : 'copy'" :size="14" />
      </button>
    </div>
  </div>

  <div v-else-if="item.type === 'assistant_message'" ref="assistantEl" class="row row-assistant" :data-seq-end="row.seqEnd">
    <template v-if="typeof assistantContent === 'string'">
      <component :is="markstream" v-if="markstream" :content="assistantContent" :final="final" />
      <div v-else class="prose" v-html="fallbackHtml"></div>
    </template>
    <div v-else class="assistant-segments">
      <template v-for="(segment, index) in assistantContent" :key="index">
        <template v-if="segment.type === 'markdown'">
          <component :is="markstream" v-if="markstream" :content="segment.text" :final="final || index < assistantContent.length - 1" />
          <div v-else class="prose" v-html="renderMarkdown(segment.text)"></div>
        </template>
        <SystemNoticeCard v-else-if="segment.type === 'system'" :notice="segment" :render-body="renderBody" @decorate="decorateMarkdown" />
        <GenUiCard v-else-if="segment.type === 'genui'" :block="segment" :final="final" :on-add-to-chat="onAddToChat" :on-send-to-chat="onSendToChat" />
        <CodexBlockCard v-else :block="segment" :final="final" :file-context="fileContext" :render-body="renderBody"
          :on-add-to-chat="onAddToChat" @decorate="decorateMarkdown" />
      </template>
    </div>
  </div>

  <details v-else-if="item.type === 'reasoning'" class="row row-line row-reasoning" :class="{ 'is-static': !expandable }" :open="open">
    <summary @pointerenter="measureHeadline" @focus="measureHeadline" @pointerdown="rememberPointer" @click="onSummaryClick">
      <span class="line-icon"><Icon name="bulb" :size="15" /></span>
      <span class="line-text">{{ headline || "Thinking" }}</span>
      <button v-if="onOpenDetails" type="button" class="icon-btn line-details" title="Open in details" aria-label="Open in details" @click.stop.prevent="openDetails">
        <Icon name="panel" :size="14" />
      </button>
    </summary>
    <div v-if="open" class="reasoning-text">
      <section v-for="(section, n) in sections" :key="n" class="reasoning-section">
        <div v-if="section.title" class="reasoning-title">{{ section.title }}</div>
        <ReasoningSectionBody :body="section.body" />
      </section>
    </div>
  </details>

  <details v-else-if="tool" class="row row-line row-tool" :class="['is-' + tool.status, 'kind-' + tool.kind, { 'is-failed': tool.failed }]" :open="open">
    <summary :title="tool.name + (tool.failed ? ' · failed' : tool.status === 'canceled' ? ' · canceled' : '')" @pointerdown="rememberPointer" @click="onSummaryClick">
      <span class="line-icon">
        <span v-if="tool.status === 'running'" class="status-dot is-running"></span>
        <Icon v-else :name="tool.icon" :size="15" />
      </span>
      <span v-if="tool.showName || !tool.summary" class="line-name">{{ tool.name }}</span>
      <span class="line-text" :class="{ mono: !['sub_agent', 'plain', 'unknown', 'mcp'].includes(tool.kind) }">{{ tool.summary }}</span>
      <span v-if="members.length > 1" class="line-count" :title="`${members.length} calls`">×{{ members.length }}</span>
      <span v-if="tool.meta" class="line-meta">{{ tool.meta }}</span>
      <span v-else-if="tool.status === 'canceled'" class="line-meta">canceled</span>
      <button v-if="subagent" type="button" class="line-open" title="Open the subagent conversation" @click.stop="openSubagent">Open</button>
      <button v-if="onOpenDetails" type="button" class="icon-btn line-details" title="Open in details" aria-label="Open in details" @click.stop.prevent="openDetails">
        <Icon name="panel" :size="14" />
      </button>
    </summary>
    <div v-if="detail" class="tool-body">
      <StepPager v-if="members.length > 1" :index="index" :count="members.length" @step="setStep($event)" />
      <ToolDetailsContent :detail="detail" />
    </div>
  </details>

  <div v-else-if="item.type === 'todo'" class="row row-todo" :tabindex="onOpenDetails ? -1 : undefined" @pointerdown="rememberPointer" @click="onTodoClick">
    <TodoChecklist :todo="todo">
      <template v-if="onOpenDetails || onTogglePin" #actions>
        <button v-if="onTogglePin" type="button" class="icon-btn" :aria-label="pinned ? 'Unpin checklist' : 'Pin checklist'" :title="pinned ? 'Unpin checklist' : 'Pin checklist'" :aria-pressed="pinned" @click.stop="onTogglePin()">
          <Icon :name="pinned ? 'pin-off' : 'pin'" :size="14" />
        </button>
        <button v-if="onOpenDetails" type="button" class="icon-btn line-details" title="Open in details" aria-label="Open in details" @click.stop="openDetails">
          <Icon name="panel" :size="14" />
        </button>
      </template>
    </TodoChecklist>
  </div>

  <div v-else-if="item.type === 'error'" class="row row-callout is-error">
    <Icon name="alert" :size="15" /> <span>{{ item.message }}</span>
  </div>

  <div v-else-if="item.type === 'notification'" class="row row-callout" :class="'is-' + item.level">
    <Icon name="alert" :size="15" /> <span>{{ item.message }}</span>
  </div>

  <div v-else-if="item.type === 'compaction'" class="row row-divider">
    <span>{{ item.status === "loading" ? "Compacting context…" : "Context compacted" }}</span>
  </div>

  <PluginRow v-else-if="item.type === 'plugin'" :item="item" :seq-start="row.seqStart" />

  <div v-else-if="item.type === 'provider_switch'" class="row row-provider-switch">
    <strong>Provider switched</strong>
    <span>{{ item.fromProvider }}<template v-if="item.fromModel"> / {{ item.fromModel }}</template> → {{ item.toProvider }}<template v-if="item.toModel"> / {{ item.toModel }}</template></span>
    <small v-if="item.context">{{ item.context.includedItems }} context items carried over <span v-if="item.context.truncated" class="provider-switch-badge">Truncated</span></small>
  </div>

  <details v-else class="row row-line row-tool" @toggle="rawOpen = ($event.currentTarget as HTMLDetailsElement).open">
    <summary>
      <span class="line-icon"><Icon name="tool" :size="15" /></span>
      <span class="line-name">{{ label }}</span>
    </summary>
    <div v-if="rawOpen" class="tool-body"><pre class="tool-pre">{{ raw }}</pre></div>
  </details>
</template>
