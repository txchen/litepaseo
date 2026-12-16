<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, shallowRef, watch } from "vue";
import Icon from "./Icon.vue";
import { clampPan, fitImage, FIT_ZOOM_THRESHOLD, MAX_ZOOM, MIN_ZOOM, resetZoom, zoomAtPoint, type GalleryImage, type Point, type Size } from "./image-zoom.ts";

const props = defineProps<{ onAddToChat?: (path: string) => void; images: GalleryImage[]; index: number }>();
const emit = defineEmits<{ close: []; "update:index": [index: number] }>();
const dialog = ref<HTMLDivElement | null>(null);
const stage = ref<HTMLDivElement | null>(null);
const previousFocus = document.activeElement;
const image = computed(() => props.images[props.index]);
const path = computed(() => {
  if (!image.value?.src || !URL.canParse(image.value.src, location.href)) return "";
  const url = new URL(image.value.src, location.href);
  if (url.origin !== location.origin || !/^\/api\/.*\/(image|raw)$/.test(url.pathname)) return "";
  const file = url.searchParams.get("path");
  const cwd = url.searchParams.get("cwd");
  return file && cwd ? cwd.replace(/[\\/]$/, "") + "/" + file : file;
});
const copied = ref("");
watch(image, () => { copied.value = ""; });
async function usePath(quote: boolean) {
  const value = path.value;
  if (!value) return;
  if (quote && props.onAddToChat) {
    emit("close");
    props.onAddToChat(value);
  } else {
    try { await navigator.clipboard.writeText(value); copied.value = "Copied"; }
    catch { copied.value = "Copy failed"; }
  }
}
const natural = shallowRef<Size>({ width: 0, height: 0 });
const viewport = shallowRef<Size>({ width: 0, height: 0 });
const geometry = computed(() => ({ viewport: viewport.value, image: fitImage(natural.value, viewport.value) }));
const transform = shallowRef(resetZoom());
const dismissY = ref(0);
const imageStyle = computed(() => ({
  width: `${geometry.value.image.width}px`, height: `${geometry.value.image.height}px`,
  transform: `translate3d(${transform.value.x}px, ${transform.value.y + dismissY.value}px, 0) scale(${transform.value.scale})`,
}));
const center = { x: 0, y: 0 };
let observer: ResizeObserver | undefined;
function measure() {
  const el = stage.value;
  if (!el || (viewport.value.width === el.clientWidth && viewport.value.height === el.clientHeight)) return;
  viewport.value = { width: el.clientWidth, height: el.clientHeight };
  transform.value = clampPan(transform.value, geometry.value);
}
onMounted(() => {
  dialog.value?.focus({ preventScroll: true });
  measure();
  observer = new ResizeObserver(measure);
  if (stage.value) observer.observe(stage.value);
});
onUnmounted(() => {
  observer?.disconnect();
  if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus({ preventScroll: true });
});
function loaded(event: Event) {
  const el = event.target as HTMLImageElement;
  natural.value = { width: el.naturalWidth, height: el.naturalHeight };
  transform.value = clampPan(transform.value, geometry.value);
}
function reset() {
  transform.value = resetZoom();
  dismissY.value = 0;
}
function zoom(factor: number, point = center) {
  transform.value = zoomAtPoint(transform.value, transform.value.scale * factor, point, geometry.value);
}
function go(step: number) {
  if (props.images.length > 1) emit("update:index", (props.index + step + props.images.length) % props.images.length);
}
function onKey(event: KeyboardEvent) {
  event.stopPropagation();
  const key = event.key;
  if (key === "Tab") {
    const buttons = Array.from(dialog.value?.querySelectorAll<HTMLElement>("button:not([disabled]), a[href]") ?? []);
    const index = buttons.indexOf(document.activeElement as HTMLElement);
    const next = event.shiftKey ? (index <= 0 ? buttons.length - 1 : index - 1) : (index + 1) % buttons.length;
    event.preventDefault();
    buttons[next]?.focus({ preventScroll: true });
    return;
  }
  if (key === "Escape") emit("close");
  else if (key === "ArrowLeft") go(-1);
  else if (key === "ArrowRight") go(1);
  else if (key === "+" || key === "=") zoom(1.25);
  else if (key === "-" || key === "_") zoom(0.8);
  else if (key === "0") reset();
  else return;
  event.preventDefault();
}
function localPoint(client: Point): Point {
  const rect = stage.value!.getBoundingClientRect();
  return { x: client.x - rect.left - rect.width / 2, y: client.y - rect.top - rect.height / 2 };
}
function onWheel(event: WheelEvent) {
  const units = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewport.value.height : 1;
  zoom(Math.exp(-event.deltaY * units * 0.002), localPoint({ x: event.clientX, y: event.clientY }));
}

const pointers = new Map<number, Point>();
let gesture: "pan" | "dismiss" | "other" | null = null;
let start = center;
let moved = false;
let pointerType = "";
let lastTap: (Point & { time: number }) | null = null;
const midpoint = (a: Point, b: Point) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const clientPoint = (event: PointerEvent) => ({ x: event.clientX, y: event.clientY });
function onPointerDown(event: PointerEvent) {
  if (event.button !== 0 || pointers.size >= 2) return;
  const point = clientPoint(event);
  pointers.set(event.pointerId, point);
  pointerType = event.pointerType;
  // Capture on the actual target so an ordinary image click does not become a backdrop click.
  (event.target as HTMLElement).setPointerCapture(event.pointerId);
  if (pointers.size === 1) {
    start = point;
    moved = false;
    gesture = transform.value.scale > FIT_ZOOM_THRESHOLD ? "pan" : null;
  } else {
    gesture = "other";
    moved = true;
    lastTap = null;
    dismissY.value = 0;
  }
}
function onPointerMove(event: PointerEvent) {
  const previous = pointers.get(event.pointerId);
  if (!previous) return;
  const point = clientPoint(event);
  pointers.set(event.pointerId, point);
  if (pointers.size === 2) {
    const other = [...pointers.entries()].find(([id]) => id !== event.pointerId)![1];
    const initial = distance(previous, other);
    if (initial < 1) return;
    const next = transform.value.scale * distance(point, other) / initial;
    transform.value = zoomAtPoint(transform.value, next, localPoint(midpoint(previous, other)), geometry.value, localPoint(midpoint(point, other)));
    return;
  }
  const dx = point.x - start.x, dy = point.y - start.y;
  if (Math.hypot(dx, dy) > 6) {
    moved = true;
    lastTap = null;
    gesture ??= pointerType === "touch" && Math.abs(dy) > Math.abs(dx) ? "dismiss" : "other";
  }
  if (gesture === "pan") {
    const t = transform.value;
    transform.value = clampPan({ scale: t.scale, x: t.x + point.x - previous.x, y: t.y + point.y - previous.y }, geometry.value);
  } else if (gesture === "dismiss") dismissY.value = dy;
}
function onPointerEnd(event: PointerEvent) {
  if (!pointers.delete(event.pointerId)) return;
  if (pointers.size) {
    start = pointers.values().next().value!;
    gesture = transform.value.scale > FIT_ZOOM_THRESHOLD ? "pan" : "other";
    return;
  }
  if (event.type !== "pointerup") {
    dismissY.value = 0;
    lastTap = null;
    moved = true;
    return;
  }
  if (gesture === "dismiss" && Math.abs(dismissY.value) >= Math.min(120, viewport.value.height * 0.2)) emit("close");
  dismissY.value = 0;
  if (pointerType !== "touch" || moved || !(event.target instanceof HTMLImageElement)) return;
  const point = clientPoint(event);
  if (lastTap && event.timeStamp - lastTap.time <= 320 && distance(lastTap, point) <= 30) {
    reset();
    lastTap = null;
  } else lastTap = { ...point, time: event.timeStamp };
}
function backdropClick() {
  if (!moved) emit("close");
}
watch(() => props.index, () => {
  pointers.clear();
  lastTap = null;
  natural.value = { width: 0, height: 0 };
  reset();
});
</script>

<template>
  <div ref="dialog" class="lightbox" role="dialog" aria-modal="true" aria-label="Image" tabindex="0"
    :style="{ backgroundColor: `rgba(0, 0, 0, ${0.88 - Math.min(0.65, Math.abs(dismissY) / 220)})` }"
    @click.self="emit('close')" @keydown="onKey" @wheel.prevent="onWheel">
    <div class="lightbox-toolbar" role="group" aria-label="Image controls">
      <!-- Keep focused zoom controls in the tab order when they reach a limit. -->
      <button type="button" aria-label="Zoom out" title="Zoom out" :aria-disabled="transform.scale <= MIN_ZOOM" @click="transform.scale > MIN_ZOOM && zoom(0.8)">−</button>
      <output aria-label="Zoom level">{{ Math.round(transform.scale * 100) }}%</output>
      <button type="button" aria-label="Zoom in" title="Zoom in" :aria-disabled="transform.scale >= MAX_ZOOM" @click="transform.scale < MAX_ZOOM && zoom(1.25)">+</button>
      <button type="button" aria-label="Reset zoom" title="Reset zoom" @click="reset"><Icon name="refresh" :size="17" /></button>
      <a v-if="image" :href="image.src" download target="_blank" rel="noopener noreferrer" aria-label="Download or open image" title="Download or open image"><Icon name="download" :size="17" /></a>
      <button type="button" class="lightbox-close" aria-label="Close image" title="Close image" @click="emit('close')"><Icon name="close" :size="22" /></button>
    </div>
    <div ref="stage" class="lightbox-stage" :class="{ 'has-path': path, 'is-zoomed': transform.scale > FIT_ZOOM_THRESHOLD }"
      @click.self="backdropClick" @pointerdown="onPointerDown" @pointermove="onPointerMove" @pointerup="onPointerEnd"
      @pointercancel="onPointerEnd" @lostpointercapture="onPointerEnd">
      <img v-if="image" :key="index" :src="image.src" :alt="image.alt || 'Image preview'" draggable="false"
        :style="imageStyle" @load="loaded" @dblclick="pointerType !== 'touch' && reset()" />
    </div>
    <template v-if="images.length > 1">
      <button type="button" class="lightbox-prev" aria-label="Previous image" @click="go(-1)">‹</button>
      <button type="button" class="lightbox-next" aria-label="Next image" @click="go(1)">›</button>
    </template>
    <div v-if="path" class="lightbox-toolbar path-actions" role="group" aria-label="Image path">
      <button type="button" @click="usePath(false)">Copy path</button>
      <button v-if="onAddToChat" type="button" @click="usePath(true)">Quote in chat</button>
    </div>
    <div class="lightbox-info" aria-live="polite">
      <span role="status">{{ copied }}</span>
      <span v-if="images.length > 1">{{ index + 1 }} / {{ images.length }}</span>
      <span v-if="natural.width && natural.height">{{ natural.width }} × {{ natural.height }}</span>
    </div>
  </div>
</template>

<style scoped>
.lightbox {
  position: fixed;
  inset: 0;
  z-index: var(--z-menu);
  overflow: hidden;
  overscroll-behavior: contain;
  color: #fff;
  --lightbox-top: max(8px, env(safe-area-inset-top, 0px));
  --lightbox-bottom: max(8px, env(safe-area-inset-bottom, 0px));
  --lightbox-left: max(8px, env(safe-area-inset-left, 0px));
  --lightbox-right: max(8px, env(safe-area-inset-right, 0px));
}
.lightbox-stage {
  position: absolute;
  inset: calc(var(--lightbox-top) + 52px) var(--lightbox-right) calc(var(--lightbox-bottom) + 32px) var(--lightbox-left);
  display: grid;
  place-items: center;
  overflow: hidden;
  touch-action: none;
  user-select: none;
}
.lightbox-stage.is-zoomed { cursor: grab; }
.lightbox-stage.is-zoomed:active { cursor: grabbing; }
.lightbox img { display: block; border-radius: 6px; }
.lightbox-toolbar, .lightbox-info, .lightbox-prev, .lightbox-next {
  position: absolute;
  border: 1px solid #666;
  border-radius: var(--radius);
  background: #222;
}
.lightbox-toolbar, .lightbox-info {
  left: 50%;
  transform: translateX(-50%);
  display: flex;
  align-items: center;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.lightbox-toolbar { top: var(--lightbox-top); z-index: 1; padding-inline: 3px; }
.lightbox-toolbar output { min-width: 4ch; text-align: center; font-size: 13px; }
.lightbox button, .lightbox a {
  color: inherit;
  display: grid;
  place-items: center;
  min-width: 44px;
  min-height: 44px;
  padding: 0;
  font-size: 21px;
  cursor: pointer;
  touch-action: manipulation;
}
.lightbox-toolbar button, .lightbox-toolbar a { background: none; border: 0; border-radius: 8px; }
.lightbox button[aria-disabled="true"] { opacity: 0.45; cursor: default; }
.lightbox button:focus-visible, .lightbox a:focus-visible { outline: 2px solid #fff; outline-offset: -3px; }
@media (hover: hover) {
  .lightbox button:not([aria-disabled="true"]):hover, .lightbox a:hover { background: #3a3a3a; }
}
.lightbox-prev, .lightbox-next { top: 50%; transform: translateY(-50%); }
.lightbox-prev { left: var(--lightbox-left); }
.lightbox-next { right: var(--lightbox-right); }
.lightbox-info { bottom: var(--lightbox-bottom); gap: 12px; padding: 3px 10px; font-size: 12px; pointer-events: none; }
.lightbox-info:empty { display: none; }
.lightbox-toolbar.path-actions { top: calc(var(--lightbox-top) + 50px); font-size: 13px; white-space: nowrap; }
.lightbox .path-actions button { font-size: 13px; padding-inline: 10px; }
.lightbox-stage.has-path { top: calc(var(--lightbox-top) + 102px); }
</style>
