<script lang="ts">
import { defineAsyncComponent } from "vue";
const CodexBlockCard = defineAsyncComponent(() => import("./CodexBlockCard.vue"));
const GenUiCard = defineAsyncComponent(() => import("./GenUiCard.vue"));
</script>

<script setup lang="ts">
import { computed, inject, nextTick, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, watch, type ShallowRef } from "vue";
import type { TimelineRow } from "../shared/wire.ts";
import { renderMarkdown } from "./markdown.ts";
import { loadMarkstream, markstream } from "./markstream-loader.ts";
import { attachQuoteCopyButtons } from "./paste-links.ts";
import { attachTableTools } from "./table-tools.ts";
import { TIMELINE_CONTEXT, fileReferenceHref, formatFullTimestamp, formatMessageTimestamp, rewriteFileLinks, rewriteImageSources, rewriteIssueLinks, rewriteMessageImages, type FileLinkContext } from "./timeline-display.ts";
import MarkdownDisclosure from "./MarkdownDisclosure.vue";
import { turnWork } from "./turn-work.ts";
import { longPrompt, plainUserMessageText, splitAssistantContent, splitUserSystemEnvelopes } from "./structured-content.ts";
import { dispatchEventId, hasDispatchHeader, splitAssistantDispatch } from "../shared/dispatch-protocol.ts";
import { parseDispatchMessage } from "./dispatch-updates.ts";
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
import SystemNoticeCard from "./SystemNoticeCard.vue";
import DispatchCard from "./DispatchCard.vue";
import DispatchEventCard from "./DispatchEventCard.vue";
import { prefs } from "./preferences.ts";
import type { RewindMode } from "../shared/wire.ts";


// Receives the row's own ref: only this component re-renders when the row changes.
const props = defineProps<{
  entry: ShallowRef<TimelineRow>;
  members?: ShallowRef<TimelineRow>[];
  work?: boolean;
  final: boolean;
  disclosureScope?: string;
  pinned?: boolean;
  onOpenDetails?: (seq: number, step: number, trigger: HTMLElement, file?: string) => void;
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
const scope = computed(() => props.disclosureScope ?? context?.value.session ?? context?.value.base);
const disclosureMembers = computed(() => members.value.map((member) => ({
  key: `${scope.value}:${member.item.callId || member.seqStart}`,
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
const dispatchCard = computed(() => {
  if (item.value.type !== "user_message") return null;
  const source = String(item.value.text ?? "").trimStart();
  if (!hasDispatchHeader(source)) return null;
  const legacy = parseDispatchMessage(source);
  if (legacy) return legacy;
  const eventId = dispatchEventId(source);
  // A truncated legacy callback has no event ID but still needs an unverified label.
  return eventId || splitAssistantDispatch(source).embeddedProtocol === source ? { kind: "event" as const, eventId } : null;
});
const userSegments = computed(() =>
  item.value.type === "user_message" && !dispatchCard.value ? splitUserSystemEnvelopes(String(item.value.text ?? "")) : null,
);
const workSummary = computed(() => props.work ? turnWork(members.value, context?.value.cwd ?? "") : null);
const foldable = computed(() => dispatchCard.value
  ? false
  : userSegments.value
    ? userSegments.value.some(segment => segment.type === "text" && longPrompt(segment.text))
    : longPrompt(String(item.value.text ?? "")));
const rowKey = computed(() => scope.value + ":" + row.value.seqStart);
const choiceKey = computed(() => rowKey.value + (props.work ? ":files" : ":prompt"));
const expanded = computed(() => {
  disclosureVersion.value;
  return disclosures.get(choiceKey.value) ?? false;
});
function expand(value: boolean) {
  disclosures.set(choiceKey.value, value);
  disclosureVersion.value++;
}
function inspectWork(event: Event, file?: string) {
  props.onOpenDetails?.(row.value.seqStart, 0, event.currentTarget as HTMLElement, file);
}
const assistantReply = computed(() => {
  const source = item.value.type === "assistant_message" ? String(item.value.text ?? "") : "";
  return context?.value.loadDispatchEvent ? splitAssistantDispatch(source) : { prose: source, embeddedProtocol: "" };
});
const assistantContent = computed(() => {
  const source = assistantReply.value.prose;
  const segments = splitAssistantContent(source);
  return segments ? segments.map((segment) =>
    segment.type === "markdown" ? { ...segment, text: rewriteAssistant(segment.text) } : segment,
  ) : rewriteAssistant(source);
});
const renderBody = (text: string) => renderMarkdown(rewriteAssistant(text));
/** Dispatch reports come from a worker workspace, not this Bot conversation; never resolve or activate internal app links/images. */
const renderDispatchBody = (text: string) => renderMarkdown(rewriteIssueLinks(text), { allowAppLinks: false });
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
    await navigator.clipboard.writeText(assistantReply.value.embeddedProtocol || plainUserMessageText(String(item.value.text ?? "")));
    copied.value = true;
    clearTimeout(copiedTimer);
    copiedTimer = setTimeout(() => (copied.value = false), 1500);
  } catch {
    /* clipboard denied */
  }
}
</script>

<template>
  <div v-if="workSummary" class="row turn-work">
    <button type="button" class="work-summary" :title="workSummary.title" @click="inspectWork($event)">
      <span v-if="workSummary.running || !final" class="status-dot is-running"></span>
      Work · {{ workSummary.steps.length }} {{ workSummary.steps.length === 1 ? 'step' : 'steps' }}<template v-if="workSummary.calls"> · {{ workSummary.calls }} {{ workSummary.calls === 1 ? 'call' : 'calls' }}</template>
      <Icon name="panel" :size="14" />
    </button>
    <template v-if="workSummary.files.length">
      <div class="work-line">
        <button type="button" :aria-expanded="expanded" @click="expand(!expanded)">
          {{ expanded ? '▾' : '▸' }} Edited {{ workSummary.files.length }} {{ workSummary.files.length === 1 ? 'file' : 'files' }}
          +{{ workSummary.add }} −{{ workSummary.del }}
        </button>
        <button type="button" @click="inspectWork($event, workSummary.files[0].path)">View changes</button>
      </div>
      <template v-if="expanded">
        <div v-for="file in workSummary.files" :key="file.path" class="work-line work-file">
          <a class="codex-file-link" :href="fileReferenceHref(file.path, undefined, fileContext)">{{ file.label }}</a>
          <span v-if="file.calls > 1" class="line-count">×{{ file.calls }}</span>
          <button type="button" :aria-label="`+${file.add} −${file.del}, view changes to ${file.label}`" :title="'View changes to ' + file.label" @click="inspectWork($event, file.path)">+{{ file.add }} −{{ file.del }}</button>
        </div>
      </template>
    </template>
  </div>
  <div v-else-if="item.type === 'user_message'" class="row row-user" :class="{ 'is-dispatch': !!dispatchCard }" @reveal-prompt="(foldable || !!dispatchCard) && expand(true)">
    <DispatchEventCard v-if="dispatchCard?.kind === 'event'" :event-id="dispatchCard.eventId" :message-id="item.clientMessageId ?? item.messageId"
      :source="item.text" :expanded="expanded" :render-body="renderDispatchBody" @toggle="expand" />
    <DispatchCard v-else-if="dispatchCard" :card="dispatchCard" :images="userImages" :expanded="expanded" :render-body="renderDispatchBody" @toggle="expand" />
    <template v-else-if="userSegments">
      <div class="assistant-segments">
        <div v-if="userImages.length" class="bubble" tabindex="-1"><div class="user-images">
          <a v-for="(url, index) in userImages" :key="url" :href="url" target="_blank" rel="noopener noreferrer" >
            <img :src="url" :alt="`Attached image ${Number(index) + 1}`" loading="lazy" />
          </a>
        </div></div>
        <template v-for="(segment, index) in userSegments" :key="index">
          <SystemNoticeCard v-if="segment.type === 'system'" :notice="segment" :render-body="renderBody" />
          <div v-else class="bubble" tabindex="-1"><span :class="{ 'prompt-folded': !expanded && longPrompt(segment.text) }">{{ segment.text }}</span></div>
        </template>
      </div>
    </template>
    <div v-else class="bubble" tabindex="-1"><div v-if="userImages.length" class="user-images">
      <a v-for="(url, index) in userImages" :key="url" :href="url" target="_blank" rel="noopener noreferrer" >
        <img :src="url" :alt="`Attached image ${Number(index) + 1}`" loading="lazy" />
      </a>
    </div><span :class="{ 'prompt-folded': foldable && !expanded }">{{ item.text }}</span></div>
    <button v-if="foldable" type="button" class="prompt-toggle" :aria-expanded="expanded" @click="expand(!expanded)">{{ expanded ? 'Show less' : 'Show more' }}</button>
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
      <template v-if="assistantContent || !assistantReply.embeddedProtocol">
        <component :is="markstream" v-if="markstream" :content="assistantContent" :final="final" />
        <div v-else class="prose" v-html="fallbackHtml"></div>
      </template>
    </template>
    <div v-else class="assistant-segments">
      <template v-for="(segment, index) in assistantContent" :key="index">
        <template v-if="segment.type === 'markdown'">
          <component :is="markstream" v-if="markstream" :content="segment.text" :final="final || index < assistantContent.length - 1" />
          <div v-else class="prose" v-html="renderMarkdown(segment.text)"></div>
        </template>
        <MarkdownDisclosure v-else-if="segment.type === 'details'" :storage-key="rowKey + ':details:' + index"
          v-slot="{ content }" :initial="segment.open" :summary="segment.summary" :body="segment.body" :rewrite="rewriteAssistant" @decorate="decorateMarkdown">
          <component :is="markstream" v-if="markstream" :content="content" :final="true" />
          <div v-else class="prose" v-html="renderMarkdown(content)"></div>
        </MarkdownDisclosure>
        <SystemNoticeCard v-else-if="segment.type === 'system'" :notice="segment" :render-body="renderBody" @decorate="decorateMarkdown" />
        <GenUiCard v-else-if="segment.type === 'genui'" :block="segment" :final="final" :on-add-to-chat="onAddToChat" :on-send-to-chat="onSendToChat" />
        <CodexBlockCard v-else :block="segment" :final="final" :file-context="fileContext" :base="context?.base" :render-body="renderBody"
          :on-add-to-chat="onAddToChat" @decorate="decorateMarkdown" />
      </template>
    </div>
    <details v-if="assistantReply.embeddedProtocol" class="dispatch-quarantine">
      <summary>This text came from the Bot reply, not a verified dispatch event.</summary>
      <button type="button" class="btn btn-sm" @click="copyMessage">{{ copied ? 'Copied' : 'Copy raw text' }}</button>
      <pre class="tool-pre">{{ assistantReply.embeddedProtocol }}</pre>
    </details>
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

  <details v-else-if="tool" class="row row-line row-tool" :data-step="members.length > 1 ? index : undefined" :class="['is-' + tool.status, 'kind-' + tool.kind, { 'is-failed': tool.failed }]" :open="open">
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
