<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";
import type { DiagnosticsReport, SlowOpenDiagnostic } from "../shared/wire.ts";
import Icon from "./Icon.vue";
import type { Api } from "./use-api.ts";

const props = defineProps<{ api: Api }>();
const emit = defineEmits<{ close: [] }>();

const dialogEl = ref<HTMLDialogElement | null>(null);
const data = ref<DiagnosticsReport | null>(null);
const loading = ref(false);
const error = ref("");
const copyStatus = ref<"" | "copied" | "failed">("");
let copyTimer: ReturnType<typeof setTimeout> | undefined;
let cleanupDismiss: (() => void) | undefined;

async function load() {
  loading.value = true;
  error.value = "";
  try {
    data.value = await props.api("/diagnostics");
  } catch (e) {
    error.value = (e as Error).message || "Could not load diagnostics.";
  } finally {
    loading.value = false;
  }
}

async function copyJson() {
  if (!data.value) return;
  clearTimeout(copyTimer);
  try {
    await navigator.clipboard.writeText(JSON.stringify(data.value, null, 2));
    copyStatus.value = "copied";
  } catch {
    copyStatus.value = "failed";
  }
  copyTimer = setTimeout(() => { copyStatus.value = ""; }, 2000);
}

function close() {
  dialogEl.value?.close();
}

function formatMs(ms: number | null | undefined): string {
  if (ms == null) return "—";
  return ms >= 1000 ? `${(ms / 1000).toFixed(2)}s` : `${ms}ms`;
}

function formatUptime(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  return h > 0 ? `${h}h ${m}m` : m > 0 ? `${m}m ${s}s` : `${s}s`;
}

function formatClock(iso: string): string {
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? new Date(parsed).toLocaleTimeString([], { hour12: false }) : iso;
}

function hostLabel(hostId: string): string {
  return data.value?.hosts.find((h) => h.id === hostId)?.label || hostId;
}

function timingsSummary(entry: SlowOpenDiagnostic): string {
  const parts: string[] = [];
  if (entry.fetchMs != null) parts.push(`fetch ${formatMs(entry.fetchMs)}`);
  if (entry.connectedMs != null) parts.push(`conn ${formatMs(entry.connectedMs)}`);
  if (entry.firstByteMs != null) parts.push(`ttfb ${formatMs(entry.firstByteMs)}`);
  if (entry.rowsMs != null) parts.push(`rows ${formatMs(entry.rowsMs)}`);
  if (entry.renderMs != null) parts.push(`render ${formatMs(entry.renderMs)}`);
  if (entry.maxGapMs) parts.push(`gap ${formatMs(entry.maxGapMs)}`);
  if (entry.attempts && entry.attempts > 1) parts.push(`${entry.attempts} tries`);
  if (entry.failures) parts.push(`${entry.failures} fail`);
  return parts.join(" · ") || "—";
}

function transportSummary(entry: SlowOpenDiagnostic): string {
  const parts = [
    entry.via,
    entry.protocol,
    entry.encoding,
    entry.engine && entry.os ? `${entry.engine}/${entry.os}` : entry.engine || entry.os,
    entry.connectionAtStart ? `host:${entry.connectionAtStart}` : undefined,
    entry.hidden ? "hidden" : undefined,
  ].filter(Boolean);
  return parts.join(" · ") || "—";
}

onMounted(() => {
  const dialog = dialogEl.value;
  if (dialog && !dialog.open) dialog.showModal();
  // Progressive light-dismiss fallback for browsers lacking native `closedby="any"` (Safari).
  if (dialog && !("closedBy" in HTMLDialogElement.prototype)) {
    const outside = (e: PointerEvent) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    let pressedOutside = false;
    const onDown = (e: PointerEvent) => { pressedOutside = outside(e); };
    const onUp = (e: PointerEvent) => { if (pressedOutside && outside(e)) dialog.close(); };
    dialog.addEventListener("pointerdown", onDown);
    dialog.addEventListener("pointerup", onUp);
    cleanupDismiss = () => {
      dialog.removeEventListener("pointerdown", onDown);
      dialog.removeEventListener("pointerup", onUp);
    };
  }
  void load();
});

onBeforeUnmount(() => {
  clearTimeout(copyTimer);
  cleanupDismiss?.();
});
</script>

<template>
  <dialog ref="dialogEl" class="diag-dialog" aria-labelledby="diagnostics-title" closedby="any" @close="emit('close')">
    <header class="diag-head">
      <div class="grow">
        <h1 id="diagnostics-title">Diagnostics</h1>
        <p class="subtle small">
          <template v-if="data">v{{ data.version }} · uptime {{ formatUptime(data.uptimeSeconds) }} · {{ formatClock(data.generatedAt) }}</template>
          <template v-else>Server health, streams, and recent slow opens</template>
        </p>
      </div>
      <div class="diag-actions">
        <button type="button" class="btn btn-outline btn-sm" :disabled="loading" @click="load">
          <Icon name="refresh" :size="14" /> {{ loading ? "Refreshing…" : "Refresh" }}
        </button>
        <button type="button" class="btn btn-outline btn-sm" :disabled="!data" @click="copyJson">
          <Icon :name="copyStatus === 'copied' ? 'check' : 'copy'" :size="14" />
          {{ copyStatus === "copied" ? "Copied" : copyStatus === "failed" ? "Copy failed" : "Copy JSON" }}
        </button>
        <button type="button" class="icon-btn" aria-label="Close diagnostics" autofocus @click="close">
          <Icon name="close" :size="18" />
        </button>
      </div>
    </header>

    <div class="diag-body">
      <p v-if="error" class="sheet-error" role="alert"><Icon name="alert" :size="15" /> {{ error }}</p>
      <p v-else-if="!data && loading" class="subtle small" role="status">Loading diagnostics…</p>

      <template v-if="data">
        <section aria-labelledby="diag-streams-heading">
          <h2 id="diag-streams-heading" class="diag-section">Active streams &amp; timelines</h2>
          <dl class="diag-metrics">
            <div class="diag-metric"><dt>Directory SSE</dt><dd>{{ data.streams.directory }}</dd></div>
            <div class="diag-metric"><dt>Timeline watchers</dt><dd>{{ data.streams.timelineWatchers }}</dd></div>
            <div class="diag-metric"><dt>Watched / views</dt><dd>{{ data.streams.watchedTimelines }} / {{ data.streams.timelineViews }}</dd></div>
            <div class="diag-metric"><dt>Loading / failed</dt><dd>{{ data.streams.loadingTimelines }} / {{ data.streams.failedTimelines }}</dd></div>
          </dl>
        </section>

        <section aria-labelledby="diag-hosts-heading">
          <h2 id="diag-hosts-heading" class="diag-section">Hosts &amp; reconnect backoff</h2>
          <div class="card">
            <div v-for="h in data.hosts" :key="h.id" class="card-row diag-host">
              <span class="status-dot" :class="h.state === 'connected' ? 'is-idle-ok' : 'is-offline'"></span>
              <div class="grow">
                <div class="row-title">{{ h.label }}</div>
                <div class="row-sub">
                  {{ h.state }}<template v-if="h.version"> · Paseo {{ h.version }}</template>
                  <template v-if="h.diagnostic?.attempt"> · attempt {{ h.diagnostic.attempt }}</template>
                  <template v-if="h.diagnostic?.nextRetryAt"> · next retry {{ formatClock(h.diagnostic.nextRetryAt) }}</template>
                  <template v-if="h.diagnostic?.lastConnectedAt"> · last connected {{ formatClock(h.diagnostic.lastConnectedAt) }}</template>
                </div>
                <div v-if="h.diagnostic?.error" class="row-sub is-error">
                  <code>{{ h.diagnostic.error.code }}</code> {{ h.diagnostic.error.message }}
                </div>
              </div>
            </div>
            <div v-if="!data.hosts.length" class="card-row muted-text small">No hosts configured.</div>
          </div>
        </section>

        <section aria-labelledby="diag-slow-caption">
          <div v-if="data.slowOpens.length" tabindex="0" role="region" aria-labelledby="diag-slow-caption" class="diag-table-wrap">
            <table class="diag-table">
              <caption id="diag-slow-caption" class="diag-section">Recent slow opens ({{ data.slowOpens.length }})</caption>
              <thead>
                <tr>
                  <th scope="col">Time</th>
                  <th scope="col">Host / Agent</th>
                  <th scope="col">Total</th>
                  <th scope="col">Timings</th>
                  <th scope="col">Transport</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="(entry, i) in data.slowOpens" :key="`${entry.time}-${entry.event}-${i}`">
                  <th scope="row">
                    <span class="diag-mono">{{ formatClock(entry.time) }}</span>
                    <span class="diag-badge">{{ entry.event === "timeline_slow_client" ? "client" : "server" }}</span>
                  </th>
                  <td :title="`${entry.hostId}:${entry.agentId}`">
                    {{ hostLabel(entry.hostId) }} <span class="diag-mono muted-text">{{ entry.agentId.slice(0, 8) }}</span>
                  </td>
                  <td class="diag-mono">{{ formatMs(entry.totalMs) }}</td>
                  <td class="diag-mono">{{ timingsSummary(entry) }}</td>
                  <td class="diag-mono">{{ transportSummary(entry) }}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <template v-else>
            <h2 id="diag-slow-caption" class="diag-section">Recent slow opens (0)</h2>
            <p class="subtle small">No slow conversation opens (≥ 3s) recorded since server start.</p>
          </template>
        </section>
      </template>
    </div>
  </dialog>
</template>

<style scoped>
.diag-dialog {
  padding: 0;
  width: min(820px, calc(100vw - 24px));
  max-width: none;
  max-height: calc(100dvh - 32px);
  border: 1px solid var(--border);
  border-radius: 18px;
  background: var(--surface-0);
  color: var(--fg);
  box-shadow: var(--shadow-lg);
}
.diag-dialog[open] {
  display: flex;
  flex-direction: column;
}
.diag-dialog:modal {
  overscroll-behavior: contain;
}
.diag-dialog::backdrop {
  background: rgba(10, 12, 16, 0.45);
  backdrop-filter: blur(2px);
  overflow: hidden;
  overscroll-behavior: contain;
}
.diag-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px 12px;
  padding: 16px 18px 12px;
  border-bottom: 1px solid var(--border);
}
.diag-head h1 {
  font-size: 17px;
}
.diag-head p {
  margin: 2px 0 0;
}
.diag-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}
.diag-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 14px 18px 18px;
  display: grid;
  gap: 16px;
}
.diag-section {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--fg-muted);
  margin: 0 0 8px;
  text-align: left;
}
.diag-metrics {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
  gap: 8px;
  margin: 0;
}
.diag-metric {
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--surface-1);
}
.diag-metric dt {
  font-size: 11.5px;
  color: var(--fg-muted);
}
.diag-metric dd {
  margin: 2px 0 0;
  font: 600 16px/1.3 var(--mono);
}
.diag-host {
  align-items: flex-start;
}
.diag-mono {
  font-family: var(--mono);
  font-size: 12px;
}
.diag-badge {
  display: inline-block;
  margin-left: 6px;
  padding: 1px 6px;
  border-radius: 999px;
  font: 500 10.5px/1.4 var(--mono);
  background: var(--surface-2);
  color: var(--fg-muted);
}
.diag-table-wrap {
  overflow: auto;
  max-inline-size: 100%;
  max-block-size: min(320px, 45dvh);
  container-type: inline-size;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
}
.diag-table {
  width: 100%;
  border-collapse: separate;
  border-spacing: 0;
  font-size: 12.5px;
  --label-2: "Host / Agent";
  --label-3: "Total";
  --label-4: "Timings";
  --label-5: "Transport";
}
.diag-table caption {
  padding: 8px 10px 4px;
}
.diag-table thead {
  position: sticky;
  inset-block-start: 0;
  z-index: 1;
  background: var(--surface-1);
}
.diag-table th,
.diag-table td {
  padding: 7px 10px;
  border-bottom: 1px solid var(--border);
  text-align: left;
  vertical-align: top;
  white-space: nowrap;
}
.diag-table thead th {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--fg-muted);
}
.diag-table tbody th {
  position: sticky;
  inset-inline-start: 0;
  background: var(--surface-0);
  font-weight: 500;
}
@container (width >= 560px) {
  .diag-table tbody tr:last-child th,
  .diag-table tbody tr:last-child td {
    border-bottom: 0;
  }
}
@container (width < 560px) {
  .diag-table,
  .diag-table thead,
  .diag-table tbody,
  .diag-table tr,
  .diag-table th,
  .diag-table td {
    display: block;
  }
  .diag-table thead {
    display: none;
  }
  .diag-table tbody {
    padding: 0 8px 8px;
  }
  .diag-table tr {
    margin-block-end: 8px;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    overflow: clip;
  }
  .diag-table tbody tr td:last-child {
    border-bottom: 0;
  }
  .diag-table tbody th {
    position: sticky;
    inset-block-start: 0;
    z-index: 2;
    background: var(--surface-1);
  }
  .diag-table td {
    white-space: normal;
    overflow-wrap: anywhere;
  }
  .diag-table td:nth-child(2)::before { content: var(--label-2) ": "; color: var(--fg-muted); font-family: var(--font); }
  .diag-table td:nth-child(3)::before { content: var(--label-3) ": "; color: var(--fg-muted); font-family: var(--font); }
  .diag-table td:nth-child(4)::before { content: var(--label-4) ": "; color: var(--fg-muted); font-family: var(--font); }
  .diag-table td:nth-child(5)::before { content: var(--label-5) ": "; color: var(--fg-muted); font-family: var(--font); }
}
</style>
