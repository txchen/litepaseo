<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from "vue";
import { sanitizeBridgeText } from "../shared/genui-prompt.ts";
import { confirmAction } from "./confirm.ts";
import type { GenUiBlock } from "./genui-blocks.ts";
import { claimGenUiFrame, releaseGenUiFrame, sampleHostTheme, touchGenUiFrame } from "./genui-frame-budget.ts";
import { resolveGenUiImages } from "./genui-images.ts";
import { highlight } from "./highlight.ts";
import { newId } from "./id.ts";
import Icon from "./Icon.vue";
import { prefs } from "./preferences.ts";
import { activeThemeId, isDark } from "./theme.ts";

const props = defineProps<{
  block: GenUiBlock;
  base?: string;
  final: boolean;
  onAddToChat?: (text: string) => void;
  onSendToChat?: (text: string) => void;
}>();

const GenUiTemplate = defineAsyncComponent(() => import("./GenUiTemplate.vue"));
const MIN_HEIGHT = 64;
const HANDSHAKE_TIMEOUT_MS = 3500;
const HOST_BRIDGE_COOLDOWN_MS = 350;

const stageEl = ref<HTMLElement | null>(null);
const iframeEl = ref<HTMLIFrameElement | null>(null);

const instanceId = ref(newId());
const frameKey = ref(0);
const isActive = ref(true);
const inViewport = ref(false);
const hasEnteredViewport = ref(false);
const paused = ref(false);
const collapsed = ref(false);
const showCode = ref(false);
const showLiveCode = ref(false);
const expandedHeight = ref(false);
const measuredHeight = ref(180);
const contentHeight = ref(0);
const diagnostic = ref<{ kind: "error" | "csp" | "timeout"; message: string } | null>(null);
const copied = ref(false);
const bridgeNotice = ref("");

let framePort: MessagePort | null = null;
let imageLoad: AbortController | undefined;
let lastHostBridgeAt = 0;
let confirmInFlight = false;
let copyTimer: ReturnType<typeof setTimeout> | undefined;
let noticeTimer: ReturnType<typeof setTimeout> | undefined;
let handshakeTimer: ReturnType<typeof setTimeout> | undefined;
let observer: IntersectionObserver | undefined;

const streaming = computed(() => !props.block.closed && !props.final);
const incomplete = computed(() => !props.block.closed && props.final);
const lineCount = computed(() => (props.block.code ? props.block.code.split(/\r?\n/).length : 0));
const isTemplate = computed(() => props.block.template !== undefined);
const highlightedCode = computed(() => showCode.value || showLiveCode.value || incomplete.value
  ? highlight(props.block.code, isTemplate.value ? "json" : "xml") : null);
const sandboxSrc = computed(() => `/__genui-sandbox#id=${encodeURIComponent(instanceId.value)}`);

function defaultMaxHeight() {
  if (typeof window === "undefined") return 560;
  return window.innerWidth <= 720 ? Math.min(440, Math.round(window.innerHeight * 0.6)) : 560;
}
function clampHeight(raw: number) {
  const max = expandedHeight.value
    ? (typeof window === "undefined" ? 900 : Math.min(900, Math.round(window.innerHeight * 0.85)))
    : defaultMaxHeight();
  return Math.max(MIN_HEIGHT, Math.min(max, Math.ceil(raw)));
}
const canExpand = computed(() => !isTemplate.value && contentHeight.value > defaultMaxHeight() + 12);
const stageHeight = computed(() => clampHeight(contentHeight.value > 0 ? contentHeight.value : measuredHeight.value));

// Once mounted, keep the iframe alive across scrolling / file tabs / Code toggles until LRU pauses it.
const shouldMountFrame = computed(
  () => !isTemplate.value && props.block.closed && isActive.value && hasEnteredViewport.value && !paused.value,
);

function flashNotice(text: string) {
  bridgeNotice.value = text;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { bridgeNotice.value = ""; }, 2600);
}

function clearHandshakeTimer() {
  clearTimeout(handshakeTimer);
  handshakeTimer = undefined;
}

function closePort() {
  imageLoad?.abort();
  imageLoad = undefined;
  if (framePort) {
    framePort.onmessage = null;
    framePort.close();
    framePort = null;
  }
}

function startHandshakeTimer() {
  clearHandshakeTimer();
  handshakeTimer = setTimeout(() => {
    if (!shouldMountFrame.value || framePort) return;
    diagnostic.value = { kind: "timeout", message: "Interactive sandbox did not respond; showing source." };
    showCode.value = true;
  }, HANDSHAKE_TIMEOUT_MS);
}

function postToFrame(payload: Record<string, unknown>) {
  if (!framePort) return;
  framePort.postMessage({ ...payload, ns: "lp-genui", id: instanceId.value });
}

function resetFrame() {
  diagnostic.value = null;
  paused.value = false;
  showCode.value = false;
  collapsed.value = false;
  hasEnteredViewport.value = true;
  closePort();
  instanceId.value = newId();
  frameKey.value++;
}

function resumeFrame() {
  paused.value = false;
  diagnostic.value = null;
  hasEnteredViewport.value = true;
  closePort();
  instanceId.value = newId();
  frameKey.value++;
}

async function copySource() {
  try {
    await navigator.clipboard.writeText(props.block.code);
    copied.value = true;
    clearTimeout(copyTimer);
    copyTimer = setTimeout(() => { copied.value = false; }, 1500);
  } catch { /* clipboard denied */ }
}

function askAgentToFix() {
  if (!props.onAddToChat || !diagnostic.value) return;
  const label = props.block.title ? `"${props.block.title}"` : "the interactive view";
  const prompt = diagnostic.value.kind === "csp"
    ? `Please fix ${label}: ${diagnostic.value.message}. Inline styles, scripts, and SVGs. Use quoted lp-image:// paths for local raster images, never base64 or external URLs.`
    : `Please fix the script error in ${label}: ${diagnostic.value.message}`;
  props.onAddToChat(prompt);
}

async function handleBridgeAction(kind: "draft" | "send", rawText: unknown) {
  const now = Date.now();
  if (now - lastHostBridgeAt < HOST_BRIDGE_COOLDOWN_MS) return;
  const text = sanitizeBridgeText(rawText);
  if (!text) return;
  lastHostBridgeAt = now;
  touchGenUiFrame(instanceId.value);
  if (kind === "draft" || prefs.genUiSendPolicy === "draft-only") {
    if (props.onAddToChat) {
      props.onAddToChat(text);
      flashNotice("Added to composer");
    } else {
      try {
        await navigator.clipboard.writeText(text);
        flashNotice("Copied (read-only view)");
      } catch { /* ignore */ }
    }
    return;
  }
  if (!props.onSendToChat) {
    try {
      await navigator.clipboard.writeText(text);
      flashNotice("Copied (read-only view)");
    } catch { /* ignore */ }
    return;
  }
  if (confirmInFlight) return;
  confirmInFlight = true;
  try {
    const ok = await confirmAction({
      title: "Send message from interactive view?",
      message: text,
      confirmLabel: "Send message",
      cancelLabel: "Cancel",
      focusCancel: true,
    });
    if (ok) props.onSendToChat(text);
  } finally {
    confirmInFlight = false;
  }
}

function onPortMessage(event: MessageEvent) {
  const data = event.data as Record<string, unknown> | null;
  if (!data || data.ns !== "lp-genui" || data.id !== instanceId.value) return;

  if (data.type === "height") {
    if (!isActive.value || !stageEl.value || stageEl.value.offsetParent === null) return;
    const h = Number(data.height);
    if (!Number.isFinite(h) || h <= 0) return;
    contentHeight.value = Math.ceil(h);
    measuredHeight.value = clampHeight(h);
    return;
  }
  if (data.type === "csp") {
    const msg = sanitizeBridgeText(data.message || "Blocked external resource by sandbox policy").slice(0, 400);
    diagnostic.value = { kind: "csp", message: msg || "Blocked external resource by sandbox policy" };
    return;
  }
  if (data.type === "error") {
    const msg = sanitizeBridgeText(data.message || "Script error").slice(0, 400);
    diagnostic.value = { kind: "error", message: msg || "Script error" };
    return;
  }
  if (data.type === "draft" || data.type === "send") {
    void handleBridgeAction(data.type, data.text);
  }
}

async function onWindowMessage(event: MessageEvent) {
  // Only accept the one-time `ready` handshake transferring a private MessagePort per frameKey.
  if (framePort) return;
  const win = iframeEl.value?.contentWindow;
  if (!win || event.source !== win || event.origin !== "null") return;
  const data = event.data as Record<string, unknown> | null;
  if (!data || data.ns !== "lp-genui" || data.id !== instanceId.value || data.type !== "ready") return;
  const port = event.ports?.[0];
  if (!port) return;
  framePort = port;
  framePort.onmessage = onPortMessage;
  framePort.start();
  clearHandshakeTimer();
  imageLoad = new AbortController();
  const content = await resolveGenUiImages(props.block.code, props.base, imageLoad.signal);
  if (framePort !== port) return;
  postToFrame({ type: "mount", ...content, theme: sampleHostTheme(isDark.value) });
}

// Latch first viewport entry so scrolling away or viewing code preserves live state up to MAX_LIVE_FRAMES.
watch([() => props.block.closed, isActive, inViewport, collapsed, showCode], ([closed, active, visible, isCollapsed, codeShown]) => {
  if (closed && active && visible && !isCollapsed && !codeShown) {
    hasEnteredViewport.value = true;
    if (paused.value) resumeFrame();
  }
}, { immediate: true });

watch([shouldMountFrame, instanceId], ([mounted, id], _prev, onCleanup) => {
  if (!mounted) return;
  diagnostic.value = null;
  claimGenUiFrame(
    id,
    () => inViewport.value && isActive.value && !collapsed.value && !showCode.value && !!stageEl.value && stageEl.value.offsetParent !== null,
    () => {
      clearHandshakeTimer();
      closePort();
      paused.value = true;
    },
  );
  startHandshakeTimer();
  onCleanup(() => {
    clearHandshakeTimer();
    closePort();
    releaseGenUiFrame(id);
  });
}, { immediate: true });

// Sync host theme changes into live frames without remounting.
watch([isDark, activeThemeId, () => prefs.fontSize], () => {
  if (!framePort) return;
  void nextTick(() => postToFrame({ type: "theme", theme: sampleHostTheme(isDark.value) }));
});

watch([() => props.block.closed, () => props.block.code, () => props.block.template, () => props.base], ([closed], [wasClosed]) => {
  if (!closed || !wasClosed || !hasEnteredViewport.value) return;
  diagnostic.value = null;
  paused.value = false;
  closePort();
  instanceId.value = newId();
  frameKey.value++;
});

watch(stageEl, (el) => {
  observer?.disconnect();
  observer = undefined;
  if (!el) return;
  if (typeof IntersectionObserver === "function") {
    observer = new IntersectionObserver(
      (entries) => {
        inViewport.value = entries.some((entry) => entry.isIntersecting);
      },
      { rootMargin: "600px 0px" },
    );
    observer.observe(el);
  } else {
    inViewport.value = true;
  }
}, { immediate: true, flush: "post" });

onMounted(() => {
  window.addEventListener("message", onWindowMessage);
});

onActivated(() => {
  isActive.value = true;
});

onDeactivated(() => {
  isActive.value = false;
  hasEnteredViewport.value = false;
  clearHandshakeTimer();
  closePort();
  releaseGenUiFrame(instanceId.value);
});

onBeforeUnmount(() => {
  window.removeEventListener("message", onWindowMessage);
  observer?.disconnect();
  clearHandshakeTimer();
  clearTimeout(copyTimer);
  clearTimeout(noticeTimer);
  closePort();
  releaseGenUiFrame(instanceId.value);
});
</script>

<template>
  <aside class="extension-card genui-card" :class="{ 'is-streaming': streaming, 'is-incomplete': incomplete }">
    <div class="extension-header genui-header">
      <Icon name="sparkle" :size="14" />
      <span class="extension-badge">{{ incomplete ? "Incomplete view" : "Interactive" }}</span>
      <strong class="extension-title">{{ block.title || "Interactive view" }}</strong>
      <span v-if="bridgeNotice" class="extension-pill genui-notice" role="status">{{ bridgeNotice }}</span>
      <span class="genui-actions">
        <template v-if="streaming">
          <button type="button" class="extension-action" @click="showLiveCode = !showLiveCode">
            {{ showLiveCode ? "Hide code" : "Live code" }}
          </button>
        </template>
        <template v-else-if="incomplete">
          <button type="button" class="extension-action" @click="showCode = !showCode">
            {{ showCode ? "Hide code" : "Show code" }}
          </button>
          <button type="button" class="extension-action" @click="copySource">{{ copied ? "Copied" : "Copy" }}</button>
        </template>
        <template v-else>
          <button type="button" class="extension-action" @click="showCode = !showCode; if (!showCode) collapsed = false">
            {{ showCode ? "Preview" : "Code" }}
          </button>
          <button type="button" class="extension-action" @click="copySource">{{ copied ? "Copied" : "Copy" }}</button>
          <button type="button" class="extension-action" title="Reset interactive state" @click="resetFrame">Reset</button>
          <button v-if="canExpand && !showCode && !collapsed" type="button" class="extension-action" @click="expandedHeight = !expandedHeight">
            {{ expandedHeight ? "Compact" : "Expand" }}
          </button>
          <button type="button" class="extension-action" @click="collapsed = !collapsed">
            {{ collapsed ? "Show" : "Collapse" }}
          </button>
        </template>
      </span>
    </div>

    <div v-if="streaming" class="genui-skeleton" role="status">
      <div class="genui-skeleton-row">
        <span class="status-dot is-running"></span>
        <span>Generating interactive view · {{ lineCount }} {{ lineCount === 1 ? "line" : "lines" }}</span>
      </div>
      <pre v-if="showLiveCode" class="genui-code"><code v-if="highlightedCode" class="hljs" v-html="highlightedCode"></code><code v-else>{{ block.code }}</code></pre>
    </div>

    <div v-else-if="incomplete" class="genui-incomplete">
      <p class="genui-diag-text">Output ended before the <code>```app</code> block closed.</p>
      <pre v-if="showCode" class="genui-code"><code v-if="highlightedCode" class="hljs" v-html="highlightedCode"></code><code v-else>{{ block.code }}</code></pre>
    </div>

    <template v-else>
      <pre v-if="showCode" class="genui-code"><code v-if="highlightedCode" class="hljs" v-html="highlightedCode"></code><code v-else>{{ block.code }}</code></pre>
      <div v-show="!showCode && !collapsed" ref="stageEl" class="genui-stage" :style="isTemplate ? { minHeight: '64px' } : { height: `${stageHeight}px` }">
        <GenUiTemplate
          v-if="block.template !== undefined && hasEnteredViewport"
          :key="frameKey"
          :name="block.template"
          :code="block.code"
          :base="base"
          @action="handleBridgeAction"
          @inspect="showCode = true"
        />
        <iframe
          v-if="shouldMountFrame"
          :key="frameKey"
          ref="iframeEl"
          class="genui-frame"
          sandbox="allow-scripts"
          referrerpolicy="no-referrer"
          allow="camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'"
          :src="sandboxSrc"
          :title="block.title || 'Interactive view'"
        />
        <div v-else-if="paused" class="genui-paused">
          <span>Paused offscreen</span>
          <button type="button" class="extension-action" @click="resumeFrame">Resume</button>
        </div>
      </div>
      <div v-if="diagnostic" class="genui-diag" role="status">
        <Icon name="alert" :size="13" />
        <span class="genui-diag-text">{{ diagnostic.message }}</span>
        <button v-if="!showCode" type="button" class="extension-action" @click="showCode = true">View code</button>
        <button v-if="onAddToChat" type="button" class="extension-action" @click="askAgentToFix">
          Ask agent to fix
        </button>
      </div>
    </template>
  </aside>
</template>
