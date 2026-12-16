<script setup lang="ts">
import { inject, onActivated, onBeforeUnmount, onDeactivated, ref, watch } from "vue";
import { newId } from "./id.ts";
import { isDark } from "./theme.ts";

const props = defineProps<{ html: string; svg: boolean; title: string }>();
const paneActive = inject<() => boolean>("litepaseo-pane-active", () => true);
const active = ref(true);
const frame = ref<HTMLIFrameElement>();
const zoom = ref(100);
const id = ref("");
let port: MessagePort | undefined;
function update(type: "mount" | "theme" | "zoom") {
  port?.postMessage({ ns: "lp-genui", id: id.value, type, preview: true, svg: props.svg,
    html: type === "mount" ? props.html : undefined, zoom: zoom.value, theme: { dark: isDark.value } });
}
function ready(event: MessageEvent) {
  if (port || !frame.value || event.source !== frame.value.contentWindow || event.origin !== "null") return;
  const data = event.data;
  if (data?.ns !== "lp-genui" || data.id !== id.value || data.type !== "ready") return;
  // Send only. Preview content cannot invoke composer actions.
  const channel = event.ports?.[0];
  if (!channel) return;
  window.removeEventListener("message", ready);
  port = channel;
  update("mount");
}
function stop() {
  window.removeEventListener("message", ready);
  port?.close();
  port = undefined;
  id.value = "";
}
// A conversation can be cached by KeepAlive or merely hidden behind a file tab.
onActivated(() => { active.value = true; });
onDeactivated(() => { active.value = false; });
onBeforeUnmount(stop);
watch([active, paneActive, () => props.html, () => props.svg], () => {
  stop();
  if (!active.value || !paneActive()) return;
  id.value = newId();
  window.addEventListener("message", ready);
}, { immediate: true });
watch(zoom, () => update("zoom"));
watch(isDark, () => update("theme"), { flush: "post" });
</script>

<template>
  <div class="html-preview">
    <div class="zoom">
      <button type="button" aria-label="Zoom out" :disabled="zoom <= 50" @click="zoom -= 25">−</button>
      <button type="button" aria-label="Reset zoom (100%)" @click="zoom = 100">{{ zoom }}%</button>
      <button type="button" aria-label="Zoom in" :disabled="zoom >= 200" @click="zoom += 25">+</button>
    </div>
    <iframe v-if="id" :key="id" ref="frame" :title="title" referrerpolicy="no-referrer"
      allow="camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'"
      sandbox="allow-scripts" :src="'/__genui-sandbox#id=' + id"></iframe>
  </div>
</template>

<style scoped>
.html-preview { display: flex; flex-direction: column; height: 100%; }
.chat-code .html-preview { height: min(60vh, 520px); }
.zoom { display: flex; justify-content: flex-end; padding: 3px 8px; background: var(--surface-1); }
.zoom button { min-width: 32px; min-height: 28px; padding: 4px; font-size: 13px; color: var(--fg); }
.zoom button:disabled { opacity: .45; }
@media (pointer: coarse) { .zoom button { min-width: 44px; min-height: 44px; } }
iframe { flex: 1; width: 100%; min-height: 0; border: none; }
</style>
