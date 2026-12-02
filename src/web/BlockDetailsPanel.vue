<script setup lang="ts">
import { computed, inject, nextTick, onMounted, onUnmounted, ref, watch, type ShallowRef } from "vue";
import type { TimelineRow } from "../shared/wire.ts";
import { TIMELINE_CONTEXT, toolDisplay, toolStatus } from "./timeline-display.ts";
import { todoContent, todoText, toolContent } from "./block-content.ts";
import { parseReasoning } from "./reasoning-format.ts";
import { toolStepIndex } from "./tool-grouping.ts";
import { safeGetItem, safeSetItem } from "./safe-storage.ts";
import { dialogOpen } from "./use-dialog.ts";
import ToolDetailsContent from "./ToolDetailsContent.vue";
import StepPager from "./StepPager.vue";
import TodoChecklist from "./TodoChecklist.vue";
import Icon from "./Icon.vue";

const props = defineProps<{
  entry: ShallowRef<TimelineRow>;
  members?: ShallowRef<TimelineRow>[];
  initialStep: number;
  streaming: boolean;
  index: number;
  count: number;
}>();
const emit = defineEmits<{ close: []; navigate: [delta: number]; imageClick: [event: MouseEvent] }>();
const context = inject(TIMELINE_CONTEXT, null);
const panel = ref<HTMLElement | null>(null);
const body = ref<HTMLElement | null>(null);
const screen = matchMedia("(width < 960px)");
const narrow = ref(screen.matches);
const fullscreen = ref(false);
const wrap = ref(true);
const FONT_KEY = "litepaseo-block-details-font";
const fontOffset = ref(clampFont(Number(safeGetItem(FONT_KEY)) || 0));
function clampFont(value: number) { return Math.round(Math.min(8, Math.max(-4, value))); }
function setFont(value: number) { fontOffset.value = clampFont(value); }
watch(fontOffset, (value) => safeSetItem(FONT_KEY, String(value)));

const step = ref(props.initialStep);
const countSteps = computed(() => props.members?.length ?? 1);
const stepIndex = computed(() => toolStepIndex(step.value, countSteps.value));
const item = computed(() => (props.members?.[stepIndex.value] ?? props.entry).value.item);
const tool = computed(() => item.value.type === "tool_call" ? toolDisplay(item.value, context?.value.cwd) : null);
const detail = computed(() => tool.value ? toolContent(item.value, tool.value.kind, context?.value.base, context?.value.cwd, true) : null);
const thought = computed(() => item.value.type === "reasoning" ? String(item.value.text ?? "") : "");
const sections = computed(() => parseReasoning(thought.value));
const todo = computed(() => item.value.type === "todo" ? todoContent(item.value) : null);
const status = computed(() => {
  if (tool.value) return toolStatus(item.value);
  if (props.streaming) return "streaming";
  if (!todo.value) return "settled";
  return todo.value.items.length && todo.value.completed === todo.value.items.length ? "completed" : "plan";
});
const running = computed(() => status.value === "running" || status.value === "streaming");
const title = computed(() => tool.value ? [tool.value.name, tool.value.summary].filter(Boolean).join(" · ") : todo.value?.title ?? "Thinking");
const copyText = computed(() => detail.value?.copyText || (todo.value ? todoText(todo.value) : thought.value));
const copied = ref(false);
async function copy() {
  const content = copyText.value;
  try {
    await navigator.clipboard.writeText(content);
    if (content === copyText.value) copied.value = true;
  } catch { /* clipboard denied */ }
}
watch(copyText, () => { copied.value = false; });

const following = ref(true);
const missedOutput = ref(false);
function toBottom() {
  const el = body.value;
  if (!el) return;
  el.scrollTop = el.scrollHeight;
  following.value = true;
  missedOutput.value = false;
}
function onScroll() {
  const el = body.value;
  if (!el) return;
  following.value = el.scrollHeight - el.scrollTop - el.clientHeight < 20;
  if (following.value) missedOutput.value = false;
}
function followChange() {
  if (running.value && following.value) toBottom();
}
function resetPosition() {
  following.value = true;
  missedOutput.value = false;
  void nextTick(() => {
    if (running.value) toBottom();
    else if (body.value) body.value.scrollTop = body.value.scrollLeft = 0;
  });
}
watch([() => props.entry, () => props.initialStep], () => { step.value = props.initialStep; resetPosition(); });
watch(stepIndex, resetPosition);
watch([detail, thought, todo, running, fontOffset, wrap, fullscreen], (_value, previous) => {
  if (!running.value && !previous[3]) return;
  if (following.value) toBottom();
  else missedOutput.value = true;
}, { flush: "post" });

const width = ref<number | null>(null);
function setWidth(value: number) { width.value = Math.min(760, Math.max(400, value)); }
let drag: { id: number; x: number; width: number } | null = null;
function resizeStart(event: PointerEvent) {
  if (event.button !== 0 || !panel.value) return;
  drag = { id: event.pointerId, x: event.clientX, width: panel.value.offsetWidth };
  (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
}
function resizeMove(event: PointerEvent) {
  if (drag?.id === event.pointerId) setWidth(drag.width + drag.x - event.clientX);
}
function resizeKey(event: KeyboardEvent) {
  if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
  event.preventDefault();
  event.stopPropagation();
  setWidth((panel.value?.offsetWidth ?? 400) + (event.key === "ArrowLeft" ? 24 : -24));
}
let pinch: { distance: number; offset: number } | null = null;
function distance(touches: TouchList) {
  return Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY);
}
function pinchStart(event: TouchEvent) {
  pinch = event.touches.length === 2 ? { distance: distance(event.touches), offset: fontOffset.value } : null;
}
function pinchMove(event: TouchEvent) {
  if (!pinch || event.touches.length !== 2) return;
  if (event.cancelable) event.preventDefault();
  setFont(pinch.offset + Math.log2(Math.max(1, distance(event.touches)) / Math.max(1, pinch.distance)) * 8);
}

function onScreen() {
  narrow.value = screen.matches;
  void nextTick(() => panel.value?.focus({ preventScroll: true }));
}
function onImageClick(event: MouseEvent) {
  if ((event.target as Element).closest(".tool-thumbnail")) emit("imageClick", event);
}
function onKey(event: KeyboardEvent) {
  const target = event.target as HTMLElement | null;
  if (event.defaultPrevented || dialogOpen() || target?.closest(".lightbox") || !panel.value?.isConnected) return;
  if (event.key === "Tab" && narrow.value) {
    const stops = Array.from(panel.value.querySelectorAll<HTMLElement>("button:not([disabled]), a[href], [tabindex='0']"))
      .filter((el) => el.getClientRects().length > 0);
    if (!target || !stops.includes(target) || (event.shiftKey ? target === stops[0] : target === stops.at(-1))) {
      event.preventDefault();
      (event.shiftKey ? stops.at(-1) : stops[0])?.focus();
    }
    return;
  }
  if (target?.isContentEditable || target?.closest("input, textarea, select") || event.altKey || event.ctrlKey || event.metaKey) return;
  if (target?.classList.contains("block-resize") && (event.key === "ArrowLeft" || event.key === "ArrowRight")) return;
  if (narrow.value && !["escape", "arrowleft", "arrowright", "w"].includes(event.key.toLowerCase()) && !panel.value.contains(target)) {
    // Don't send background shortcuts if focus escaped after a streaming update.
    event.preventDefault();
    panel.value.focus({ preventScroll: true });
    return;
  }
  switch (event.key.toLowerCase()) {
    case "arrowleft": emit("navigate", -1); break;
    case "arrowright": emit("navigate", 1); break;
    case "w": if (detail.value) wrap.value = !wrap.value; else return; break;
    default: return;
  }
  event.preventDefault();
}
function onEscape(event: KeyboardEvent) {
  if (event.key !== "Escape") return;
  const target = event.target as HTMLElement | null;
  if (event.defaultPrevented || dialogOpen() || target?.closest(".lightbox") || !panel.value?.isConnected) return;
  if (target?.isContentEditable || target?.closest("input, textarea, select") || event.altKey || event.ctrlKey || event.metaKey) return;
  event.preventDefault();
  emit("close");
}
onMounted(() => {
  panel.value?.focus({ preventScroll: true });
  resetPosition();
  screen.addEventListener("change", onScreen);
  window.addEventListener("keydown", onKey, true);
  window.addEventListener("keydown", onEscape);
});
onUnmounted(() => {
  screen.removeEventListener("change", onScreen);
  window.removeEventListener("keydown", onKey, true);
  window.removeEventListener("keydown", onEscape);
});
</script>

<template>
  <Teleport to="body" :disabled="!narrow">
    <div v-if="narrow" class="block-details-scrim" aria-hidden="true" @click="emit('close')"></div>
    <section ref="panel" class="block-details" :class="{ 'is-narrow': narrow, 'is-fullscreen': fullscreen }"
      :style="width === null ? undefined : { '--details-width': width + 'px' }"
      role="dialog" aria-label="Block details" :aria-modal="narrow ? 'true' : undefined" tabindex="-1"
      @keydown="narrow && $event.key !== 'Escape' && $event.stopPropagation()">
      <div v-if="!narrow" class="block-resize" role="separator" tabindex="0" aria-orientation="vertical" aria-label="Resize block details"
        @keydown="resizeKey" @pointerdown="resizeStart" @pointermove="resizeMove" @lostpointercapture="drag = null" />
      <button v-if="narrow" type="button" class="block-drawer-handle" :aria-label="fullscreen ? 'Fit block details' : 'Expand block details'"
        :title="fullscreen ? 'Fit block details' : 'Expand block details'"
        :aria-pressed="fullscreen" @click="fullscreen = !fullscreen"><Icon :name="fullscreen ? 'minimize' : 'maximize'" :size="14" /></button>
      <header class="block-details-header">
        <Icon :name="tool?.icon ?? (todo ? 'list' : 'bulb')" :size="16" />
        <strong class="block-details-title" :class="{ mono: tool && ['shell', 'read', 'edit', 'write'].includes(tool.kind) }" :title="title">{{ title }}</strong>
        <span v-if="status" class="block-status" :class="'is-' + status">{{ status }}</span>
        <div class="block-step-pager" role="group" aria-label="Turn blocks">
          <button type="button" class="icon-btn" aria-label="Previous block" title="Previous block" :disabled="index <= 0" @click="emit('navigate', -1)"><Icon name="chevron-left" :size="15" /></button>
          <span>{{ index + 1 }} / {{ count }}</span>
          <button type="button" class="icon-btn" aria-label="Next block" title="Next block" :disabled="index >= count - 1" @click="emit('navigate', 1)"><Icon name="chevron-right" :size="15" /></button>
        </div>
        <button type="button" class="icon-btn" aria-label="Close block details" title="Close block details (Esc)" @click="emit('close')"><Icon name="close" :size="16" /></button>
      </header>
      <div class="block-details-toolbar" role="group" aria-label="Display controls">
        <button v-if="detail" type="button" class="btn btn-ghost" :aria-pressed="wrap" title="Toggle line wrap (W)" @click="wrap = !wrap"><Icon name="wrap" :size="14" />Wrap</button>
        <StepPager v-if="countSteps > 1" :index="stepIndex" :count="countSteps" @step="step = $event" />
        <button type="button" class="btn btn-ghost" :disabled="!copyText" @click="copy"><Icon :name="copied ? 'check' : 'copy'" :size="14" />{{ copied ? 'Copied' : 'Copy' }}</button>
        <div class="block-font-controls" role="group" aria-label="Font size">
          <button type="button" class="btn btn-ghost" aria-label="Decrease font size" :disabled="fontOffset <= -4" @click="setFont(fontOffset - 1)">A−</button>
          <button type="button" class="btn btn-ghost" aria-label="Reset font size" :disabled="fontOffset === 0" @click="setFont(0)">Reset</button>
          <button type="button" class="btn btn-ghost" aria-label="Increase font size" :disabled="fontOffset >= 8" @click="setFont(fontOffset + 1)">A+</button>
        </div>
      </div>
      <div ref="body" class="block-details-body" :class="{ 'is-wrapped': wrap }" :style="{ '--details-font-offset': fontOffset + 'px' }"
        role="region" aria-label="Block content" tabindex="0" @scroll.passive="onScroll" @load.capture="followChange" @click="onImageClick"
        @touchstart.passive="pinchStart" @touchmove="pinchMove" @touchend.passive="pinch = null" @touchcancel.passive="pinch = null">
        <ToolDetailsContent v-if="detail" :detail="detail" />
        <TodoChecklist v-else-if="todo" :todo="todo" />
        <section v-for="(section, n) in sections" :key="n" class="reasoning-section">
          <div v-if="section.title" class="reasoning-title">{{ section.title }}</div>
          <div v-if="section.body" class="reasoning-prose">{{ section.body }}</div>
        </section>
      </div>
      <button v-if="!following && (running || missedOutput)" type="button" class="btn block-latest" @click="toBottom">
        <Icon name="arrow-down" :size="14" /> Back to latest
      </button>
    </section>
  </Teleport>
</template>

<style scoped>
.block-details-scrim { position: fixed; inset: 0; z-index: var(--z-overlay); background: rgb(0 0 0 / 45%); }
.block-details {
  position: absolute; inset: 0 0 0 auto; z-index: 4;
  width: var(--details-width, clamp(400px, 36vw, 600px)); max-width: 100%;
  display: flex; flex-direction: column; min-height: 0; outline: none;
  background: var(--surface-1); border-inline-start: 1px solid var(--border); box-shadow: var(--shadow-lg);
}
.block-details.is-narrow {
  position: fixed; inset: auto 0 0; z-index: var(--z-overlay-nested);
  width: 100%; height: 58dvh; border: 1px solid var(--border); border-radius: 16px 16px 0 0;
  padding-bottom: env(safe-area-inset-bottom);
}
.block-details.is-narrow.is-fullscreen { height: 92dvh; }
.block-resize { position: absolute; inset: 0 auto 0 -5px; width: 10px; touch-action: none; cursor: col-resize; }
.block-resize:hover, .block-resize:focus-visible { background: var(--selected); }
.block-drawer-handle { align-self: center; display: grid; place-items: center; width: 72px; height: 24px; color: var(--fg-muted); }
.block-details-header, .block-details-toolbar { display: flex; align-items: center; gap: 6px; padding: 8px 10px; border-bottom: 1px solid var(--border); }
.block-details-header > .icon, .block-details-header > button { flex: none; }
.block-details-title { flex: 1; min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font-size: 13px; }
.block-details-title.mono { font-family: var(--mono); }
.block-status { font-size: 11px; color: var(--fg-muted); padding: 2px 6px; border-radius: 8px; background: var(--surface-2); }
.block-status.is-failed { color: var(--danger); background: var(--danger-soft); }
.block-status.is-running, .block-status.is-streaming { color: var(--running); }
.block-details-toolbar { flex-wrap: wrap; gap: 3px; }
.block-details-toolbar .btn { padding-inline: 6px; font-size: 12px; min-height: 28px; }
.block-details-toolbar .btn[aria-pressed='true'] { background: var(--selected); color: var(--fg); }
.block-font-controls { display: inline-flex; margin-inline-start: auto; }
.block-details-body { flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; touch-action: pan-x pan-y; padding: 10px 12px 42px; font-size: calc(var(--chat-font-size, 14.5px) + var(--details-font-offset)); }
.block-details-body :deep(.tool-pre) { margin-bottom: 6px; max-height: none; overflow: visible; white-space: pre; overflow-wrap: normal; width: max-content; min-width: 100%; font-size: calc(var(--code-font-size, 13px) + var(--details-font-offset)); }
.block-details-body.is-wrapped :deep(.tool-pre) { width: auto; white-space: pre-wrap; overflow-wrap: anywhere; }
.block-details-body :deep(.todo-items) { font-size: inherit; }
.block-latest { position: absolute; inset: auto 12px max(8px, env(safe-area-inset-bottom)) auto; border-radius: 999px; background: var(--surface-2); border: 1px solid var(--border); box-shadow: var(--shadow-lg); }
</style>
