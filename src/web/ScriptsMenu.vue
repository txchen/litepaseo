<script setup lang="ts">
import { onUnmounted, ref, watch } from "vue";
import type { WorkspaceScriptInfo, TunnelProviderInfo } from "../shared/wire.ts";
import Icon from "./Icon.vue";
import type { Api } from "./use-api.ts";

const props = defineProps<{
  hostId: string;
  workspaceId: string;
  api: Api;
}>();

const open = ref(false);
const scripts = ref<WorkspaceScriptInfo[]>([]);
const loading = ref(false);
const canShareTunnels = ref(false);
const providers = ref<TunnelProviderInfo[]>([]);
const choosing = ref<string | null>(null);
const busy = ref<string | null>(null);
const error = ref("");
let workspaceGeneration = 0;
let listGeneration = 0;
onUnmounted(() => { workspaceGeneration++; listGeneration++; });

async function load() {
  const wsGen = workspaceGeneration;
  const gen = ++listGeneration;
  const hostId = props.hostId;
  const workspaceId = props.workspaceId;
  loading.value = true;
  error.value = "";
  try {
    const res = await props.api(`/hosts/${encodeURIComponent(hostId)}/workspaces/${encodeURIComponent(workspaceId)}/scripts`);
    if (wsGen !== workspaceGeneration || gen !== listGeneration) return;
    scripts.value = Array.isArray(res.scripts) ? res.scripts : [];
    canShareTunnels.value = res.canShareTunnels === true;
  } catch (e) {
    if (wsGen === workspaceGeneration && gen === listGeneration) error.value = (e as Error).message || "Could not load scripts.";
  } finally {
    if (wsGen === workspaceGeneration && gen === listGeneration) loading.value = false;
  }
}

function toggle() {
  open.value = !open.value;
  if (open.value) void load();
}

const isRunning = (s: WorkspaceScriptInfo) => s.lifecycle === "running" || s.lifecycle === "starting";

async function runAction(s: WorkspaceScriptInfo, action: "start" | "stop" | "tunnel/open" | "tunnel/close", providerId?: string) {
  const wsGen = workspaceGeneration;
  const hostId = props.hostId;
  const workspaceId = props.workspaceId;
  busy.value = s.scriptName;
  error.value = "";
  try {
    const res = await props.api(
      `/hosts/${encodeURIComponent(hostId)}/workspaces/${encodeURIComponent(workspaceId)}/scripts/${encodeURIComponent(s.scriptName)}/${action}`,
      "POST",
      providerId ? { providerId } : {},
      action === "tunnel/open" ? 45_000 : undefined,
    );
    if (wsGen !== workspaceGeneration) return;
    if (Array.isArray(res.scripts)) {
      listGeneration++;
      scripts.value = res.scripts;
    } else await load();
  } catch (e) {
    if (wsGen !== workspaceGeneration) return;
    if (action === "tunnel/open" || action === "tunnel/close") {
      await load();
      if (wsGen !== workspaceGeneration) return;
      error.value = `Could not confirm tunnel ${action === "tunnel/open" ? "opening" : "closing"}. The request may have completed on the host. ${error.value ? "State refresh failed; refresh scripts to check sharing status." : "Sharing status refreshed from the host."}`;
    } else error.value = (e as Error).message || `Could not ${action} script.`;
  } finally {
    if (wsGen === workspaceGeneration && busy.value === s.scriptName) busy.value = null;
  }
}

function safeUrl(value: string | null | undefined): string | undefined {
  if (!value || !/^https?:\/\//i.test(value)) return;
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") return;
    return url.href;
  } catch { return; }
}
async function share(s: WorkspaceScriptInfo) {
  const gen = workspaceGeneration;
  busy.value = s.scriptName;
  error.value = "";
  choosing.value = null;
  try {
    const result = await props.api(`/hosts/${encodeURIComponent(props.hostId)}/tunnel-providers`);
    if (gen !== workspaceGeneration) return;
    providers.value = result.providers ?? [];
    const available = providers.value.filter(p => p.availability.status === "available");
    if (available.length === 1) await runAction(s, "tunnel/open", available[0]!.id);
    else choosing.value = s.scriptName;
  } catch (e) { if (gen === workspaceGeneration) error.value = (e as Error).message; }
  finally { if (gen === workspaceGeneration) busy.value = null; }
}
async function copyUrl(url: string) {
  const gen = workspaceGeneration;
  try { await navigator.clipboard.writeText(url); }
  catch { if (gen === workspaceGeneration) error.value = "Could not copy URL."; }
}
watch(() => [props.hostId, props.workspaceId], () => {
  workspaceGeneration++;
  listGeneration++;
  open.value = false;
  loading.value = false;
  busy.value = null;
  error.value = "";
  scripts.value = [];
  canShareTunnels.value = false;
  choosing.value = null;
  providers.value = [];
});
</script>

<template>
  <div class="scripts-wrap">
    <button
      type="button"
      class="icon-btn head-tool"
      :class="{ chosen: open }"
      :aria-expanded="open"
      aria-label="Workspace scripts"
      title="Workspace scripts & services"
      @click="toggle"
    >
      <Icon name="play" :size="15" />
    </button>
    <div v-if="open" class="scripts-popover" role="dialog" aria-label="Workspace scripts">
      <header class="scripts-head">
        <strong>Scripts</strong>
        <button type="button" class="icon-btn" :disabled="loading" title="Refresh" aria-label="Refresh scripts" @click="load">
          <span v-if="loading" class="spinner spinner-sm"></span><Icon v-else name="refresh" :size="13" />
        </button>
        <button type="button" class="icon-btn" aria-label="Close" @click="open = false"><Icon name="close" :size="13" /></button>
      </header>
      <p v-if="error" class="setting-note is-error" role="alert">{{ error }}</p>
      <p v-else-if="loading && !scripts.length" class="row-sub">Loading scripts…</p>
      <p v-else-if="!scripts.length" class="row-sub">No scripts configured in paseo.json for this project.</p>
      <div v-for="s in scripts" :key="s.scriptName" class="script-row">
        <span class="status-dot" :class="isRunning(s) ? 'is-running' : s.lifecycle === 'failed' ? 'is-error' : 'is-idle'"></span>
        <div class="grow">
          <div class="row-title">{{ s.scriptName }} <small v-if="s.port" class="hs-tag">:{{ s.port }}</small></div>
          <div class="row-sub">{{ s.type }} · {{ s.lifecycle }}<template v-if="s.health"> · {{ s.health }}</template></div>
          <div v-if="canShareTunnels && s.type === 'service' && isRunning(s)" class="row-sub">
            <template v-if="s.tunnel && s.tunnel.state !== 'closed'">
              <span>{{ s.tunnel.state }}</span>
              <template v-if="safeUrl(s.tunnel.url)">
                <a :href="safeUrl(s.tunnel.url)" target="_blank" rel="noopener noreferrer">{{ safeUrl(s.tunnel.url) }}</a>
                <button class="btn btn-sm btn-outline" @click="copyUrl(safeUrl(s.tunnel.url)!)">Copy URL</button>
              </template>
              <p v-if="s.tunnel.error || s.tunnel.detail">{{ s.tunnel.error || s.tunnel.detail }}</p>
              <button class="btn btn-sm btn-outline" :disabled="!!busy" @click="runAction(s, 'tunnel/close')">Stop sharing</button>
            </template>
            <template v-else>
              <button class="btn btn-sm btn-outline" :disabled="!!busy" @click="share(s)">Share</button>
              <div v-if="choosing === s.scriptName">
                <p v-if="!providers.length">No tunnel providers installed.</p>
                <div v-for="p in providers" :key="p.id">
                  <button v-if="p.availability.status === 'available'" class="btn btn-sm btn-outline" :disabled="!!busy" @click="choosing = null; runAction(s, 'tunnel/open', p.id)">{{ p.label }}</button>
                  <span v-else>{{ p.label }}: {{ p.availability.reason }} {{ p.availability.fixHint }}</span>
                </div>
              </div>
            </template>
          </div>
        </div>
        <a v-if="safeUrl(s.proxyUrl) && isRunning(s)" :href="safeUrl(s.proxyUrl)" target="_blank" rel="noopener noreferrer" class="icon-btn" title="Open service URL" aria-label="Open service URL">
          <Icon name="external" :size="13" />
        </a>
        <button
          v-if="isRunning(s)"
          type="button"
          class="btn btn-sm btn-outline"
          :disabled="busy === s.scriptName"
          @click="runAction(s, 'stop')"
        >
          <Icon name="stop" :size="11" />Stop
        </button>
        <button
          v-else
          type="button"
          class="btn btn-sm btn-primary"
          :disabled="busy === s.scriptName"
          @click="runAction(s, 'start')"
        >
          <Icon name="play" :size="11" />Run
        </button>
      </div>
    </div>
  </div>
</template>
