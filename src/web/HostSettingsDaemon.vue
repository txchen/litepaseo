<script setup lang="ts">
import type { ConnectedClientInfo } from "../shared/wire.ts";
import { ref, watch } from "vue";
import { confirmAction } from "./confirm.ts";
import type { DaemonTailscaleSetResponse } from "@getpaseo/protocol/messages";
import type { Api } from "./use-api.ts";

/** Host settings · Daemon: its version and status, restart and self-update (run by the page). */
const props = defineProps<{
  api: Api;
  /** The host's `/api` path. */
  base: string;
  version: string;
  desktopManaged: boolean;
  features: Record<string, boolean>;
  /** Unsaved edits block restarting. */
  dirty: boolean;
  locked: boolean;
  restarting: boolean;
  lifecycleJob: any;
}>();
/** The last lifecycle or status failure. */
const error = defineModel<string>("error", { required: true });
const emit = defineEmits<{ lifecycle: [action: "restart" | "update"] }>();
const message = (e: unknown) => (e as Error).message || "Request failed";

type Tailscale = DaemonTailscaleSetResponse["payload"]["tailscale"];
const tailscale = ref<Tailscale | null>(null);
const tailscaleBusy = ref(false);
async function refreshTailscale() {
  tailscaleBusy.value = true;
  try {
    tailscale.value = (await props.api(props.base + "/status?includeProviders=0")).tailscale ?? null;
  } catch (e) { error.value = message(e); }
  finally { tailscaleBusy.value = false; }
}
watch(() => props.features.tailscale, (enabled) => { if (enabled) void refreshTailscale(); }, { immediate: true });
async function toggleTailscale() {
  if (!tailscale.value || tailscaleBusy.value) return;
  const enabled = tailscale.value.state === "off";
  const confirm = () => confirmAction({ title: "Disable Tailscale?", message: "This may disconnect your current connection to this host.", confirmLabel: "Disable", danger: true });
  let confirmed = false;
  tailscaleBusy.value = true;
  try {
    if (!enabled && tailscale.value.disconnectsCurrentConnection) {
      if (!(await confirm())) return;
      confirmed = true;
    }
    let result = await props.api(props.base + "/tailscale", "POST", { enabled, confirmed });
    if (result.confirmationRequired) {
      if (!(await confirm())) return;
      result = await props.api(props.base + "/tailscale", "POST", { enabled, confirmed: true });
    }
    tailscale.value = result.tailscale;
  } catch (e) { error.value = message(e); }
  finally { tailscaleBusy.value = false; }
}
const devices = ref<ConnectedClientInfo[] | null>(null);
const devicesBusy = ref(false);
let deviceGeneration = 0;
watch(() => props.base, () => { deviceGeneration++; devices.value = null; devicesBusy.value = false; });
async function loadDevices() {
  const gen = deviceGeneration;
  devicesBusy.value = true;
  try {
    const result = await props.api(props.base + "/clients");
    if (gen === deviceGeneration) devices.value = result.sessions;
  } catch (e) { if (gen === deviceGeneration) error.value = message(e); }
  finally { if (gen === deviceGeneration) devicesBusy.value = false; }
}
const status = ref("");
const statusBusy = ref(false);
async function showStatus() {
  if (status.value) {
    status.value = "";
    return;
  }
  statusBusy.value = true;
  try {
    status.value = JSON.stringify(await props.api(props.base + "/status"), null, 2);
  } catch (e) {
    error.value = message(e);
  } finally {
    statusBusy.value = false;
  }
}
</script>

<template>
  <h2 id="hs-daemon" class="section-label">Daemon</h2>
  <div class="card">
    <div class="card-row hs-daemon">
      <div class="grow">
        <div class="row-title">Paseo {{ version || "version unknown" }}</div>
        <div class="row-sub">
          <template v-if="desktopManaged">Managed by Paseo Desktop. Update it through Desktop.</template>
          <template v-else-if="!features.daemonSelfUpdate">This installation cannot update itself remotely.</template>
          <template v-else-if="dirty">Save or discard your changes before restarting.</template>
          <template v-else>Restarting interrupts running agents briefly.</template>
        </div>
      </div>
      <div class="hs-row-actions">
        <button v-if="features.daemonStatusRpc" type="button" class="btn btn-outline btn-sm" :disabled="statusBusy" @click="showStatus">
          {{ status ? "Hide status" : "Status" }}
        </button>
        <button v-if="features.daemonStatusRpc" type="button" class="btn btn-outline btn-sm" :disabled="dirty || locked" @click="emit('lifecycle', 'restart')">
          Restart…
        </button>
        <button
          v-if="features.daemonStatusRpc && features.daemonSelfUpdate && !desktopManaged"
          type="button"
          class="btn btn-outline btn-sm"
          :disabled="dirty || locked"
          @click="emit('lifecycle', 'update')"
        >
          Update & restart…
        </button>
      </div>
    </div>
  </div>
  <h2 v-if="features.connectedClients" id="hs-devices" class="section-label">Connected devices</h2>
  <section v-if="features.connectedClients" class="card">
    <div class="card-row"><strong class="grow">Connected devices</strong><button class="btn btn-outline btn-sm" :disabled="devicesBusy" @click="loadDevices">{{ devices ? 'Refresh' : 'Devices' }}</button></div>
    <p v-if="devices && !devices.length" class="card-row subtle">No connected devices.</p>
    <div v-for="device in devices" :key="device.sessionId" class="card-row">
      <div class="grow">
        <div class="row-title">{{ device.name || device.clientType }} <span v-if="device.isCurrentSession" class="badge">This client</span></div>
        <div class="row-sub">{{ device.platform }} · {{ device.appVersion }} <span class="badge">{{ device.transport === 'local_ipc' ? 'local' : device.transport }}</span> · {{ new Date(device.connectedAt).toLocaleString() }}</div>
        <span v-for="permission in device.permissions" :key="permission" class="hs-tag">{{ permission }}</span>
      </div>
    </div>
  </section>
  <h2 v-if="features.tailscale" id="hs-tailscale" class="section-label">Tailscale</h2>
  <div v-if="features.tailscale" class="card card-row">
    <div class="grow">
      <div class="row-title">Tailscale · {{ tailscale?.state ?? 'unavailable' }}</div>
      <div class="row-sub">{{ tailscale?.address || tailscale?.ip }}</div>
      <div v-if="tailscale?.lockedBy" class="row-sub">Controlled by {{ tailscale.lockedBy === 'main' ? 'the main listener configuration' : 'a launch override' }}. Change it on the host.</div>
    </div>
    <button type="button" class="btn btn-outline btn-sm" :disabled="tailscaleBusy" @click="refreshTailscale">Refresh</button>
    <button type="button" class="btn btn-outline btn-sm" :disabled="tailscaleBusy || locked || !tailscale || !!tailscale.lockedBy || tailscale.state === 'unavailable'" @click="toggleTailscale">{{ tailscale?.state === 'off' ? 'Enable' : 'Disable' }}</button>
  </div>
  <p
    v-if="lifecycleJob && !restarting"
    role="status"
    class="setting-note"
    :class="{ 'is-error': lifecycleJob.state === 'failed' }"
  >
    {{ lifecycleJob.phase }}<span v-if="lifecycleJob.version"> · {{ lifecycleJob.version }}</span><span v-if="lifecycleJob.error">: {{ lifecycleJob.error }}</span>
  </p>
  <p v-if="error" class="setting-note is-error" role="alert">{{ error }}</p>
  <pre v-if="status" class="hs-output">{{ status }}</pre>
</template>
