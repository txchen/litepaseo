<script setup lang="ts">
import { onMounted, ref } from "vue";
import type { Api } from "./use-api.ts";
import Icon from "./Icon.vue";
import { confirmAction } from "./confirm.ts";

const props = defineProps<{ request: Api; totpEnabled: boolean }>();
const emit = defineEmits<{ signedOut: []; totpChanged: [enabled: boolean] }>();

type Device = { id: string; label: string; created: number; lastSeen: number; current: boolean };
const devices = ref<Device[]>([]);
const setup = ref<{ secret: string; qr: string } | null>(null);
const code = ref("");
const securityError = ref("");
const securityBusy = ref(false);

async function loadDevices() {
  devices.value = await props.request("/sessions");
}
async function securityAction(fn: () => Promise<void>) {
  securityBusy.value = true;
  securityError.value = "";
  try {
    await fn();
  } catch (e) {
    securityError.value = (e as Error).message;
  } finally {
    securityBusy.value = false;
  }
}
const beginTotp = () =>
  securityAction(async () => {
    setup.value = await props.request("/totp/setup", "POST", {});
    code.value = "";
  });
const confirmTotp = () =>
  securityAction(async () => {
    await props.request("/totp/confirm", "POST", { code: code.value.trim() });
    setup.value = null;
    code.value = "";
    emit("totpChanged", true);
  });
const disableTotp = () =>
  securityAction(async () => {
    await props.request("/totp/disable", "POST", { code: code.value.trim() });
    code.value = "";
    emit("totpChanged", false);
  });
const revoke = (device: Device) =>
  securityAction(async () => {
    await props.request("/sessions/" + encodeURIComponent(device.id), "DELETE");
    if (device.current) emit("signedOut");
    else await loadDevices();
  });
const signOutEverywhere = () =>
  securityAction(async () => {
    if (!(await confirmAction({ title: "Sign out every device, including this one?", message: "Their notifications stop too.", confirmLabel: "Sign out everywhere", danger: true }))) return;
    await props.request("/sessions/revoke-all", "POST", {});
    emit("signedOut");
  });

const ago = (t: number) => {
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 90) return "just now";
  if (s < 5400) return `${Math.round(s / 60)} min ago`;
  if (s < 129600) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} days ago`;
};

onMounted(() => { void securityAction(loadDevices); });
</script>

<template>
  <h2 class="section-label">Sign-in</h2>
  <div class="card">
    <div class="card-row">
      <span class="setting-icon"><Icon name="shield" :size="16" /></span>
      <div class="grow">
        <div class="row-title">Authenticator code</div>
        <div class="row-sub">
          {{ totpEnabled ? "On. Sign in with your access token and a 6-digit authenticator code." : "Require an authenticator code in addition to your access token. Other browsers will need to sign in again." }}
        </div>
      </div>
      <button v-if="!totpEnabled && !setup" class="btn btn-outline" :disabled="securityBusy" @click="beginTotp">Set up</button>
    </div>
    <div v-if="setup" class="card-row totp-setup">
      <img :src="setup.qr" alt="Authenticator QR code" width="164" height="164" />
      <div class="grow">
        <p class="row-sub">Scan with Google Authenticator, 1Password, Authy or similar. Or enter this key:</p>
        <code class="secret">{{ setup.secret.match(/.{1,4}/g)?.join(" ") }}</code>
        <form class="code-form" @submit.prevent="confirmTotp">
          <input v-model="code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="123456" aria-label="Code from your app" />
          <button class="btn btn-primary" :disabled="securityBusy || code.trim().length !== 6">Turn on</button>
          <button type="button" class="btn btn-ghost" @click="setup = null">Cancel</button>
        </form>
      </div>
    </div>
    <div v-if="totpEnabled" class="card-row">
      <form class="code-form grow" @submit.prevent="disableTotp">
        <input v-model="code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="Current code" aria-label="Current code" />
        <button class="btn btn-outline" :disabled="securityBusy || code.trim().length !== 6">Turn off</button>
      </form>
    </div>
  </div>
  <p v-if="securityError" class="setting-note is-error" role="alert">{{ securityError }}</p>

  <h2 class="section-label">Signed-in devices</h2>
  <div class="card">
    <div v-for="d in devices" :key="d.id" class="card-row">
      <span class="setting-icon"><Icon :name="/iOS|Android/.test(d.label) ? 'phone' : 'monitor'" :size="16" /></span>
      <div class="grow">
        <div class="row-title">{{ d.label }}<span v-if="d.current" class="pill pill-current">This device</span></div>
        <div class="row-sub">Active {{ ago(d.lastSeen) }} · signed in {{ new Date(d.created).toLocaleDateString() }}</div>
      </div>
      <button class="btn btn-outline" :disabled="securityBusy" @click="revoke(d)">{{ d.current ? "Sign out" : "Revoke" }}</button>
    </div>
    <div v-if="!devices.length" class="card-row row-sub">Signed in with the access token only.</div>
  </div>
  <div class="form-actions spaced">
    <button class="btn btn-ghost" :disabled="securityBusy" @click="signOutEverywhere">Sign out everywhere</button>
  </div>
</template>
