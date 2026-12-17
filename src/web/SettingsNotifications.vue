<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import type { Api } from "./use-api.ts";
import Icon from "./Icon.vue";
import { currentSubscription, disablePush, enablePush, pushSupport, updatePushPrefs, type PushPrefs } from "./pwa.ts";

const props = defineProps<{ request: Api }>();

const support = pushSupport();
const subscription = ref<PushSubscription | null>(null);
const prefs = ref<PushPrefs>({ attention: true, failures: true, turns: true });
const permission = ref(typeof Notification === "undefined" ? "default" : Notification.permission);
const pushBusy = ref(false);
const pushMessage = ref("");
const pushError = ref("");

async function refreshPush() {
  if (support !== "supported") return;
  subscription.value = await currentSubscription();
  if (!subscription.value) return;
  const status = await props.request("/push/status", "POST", { endpoint: subscription.value.endpoint });
  if (status.subscribed) prefs.value = { ...status.prefs, failures: status.prefs.failures ?? status.prefs.turns };
  else subscription.value = null; // registered in the browser but unknown to this server
}
async function pushAction(fn: () => Promise<void>) {
  pushBusy.value = true;
  pushError.value = pushMessage.value = "";
  try {
    await fn();
  } catch (e) {
    pushError.value = (e as Error).message;
  } finally {
    pushBusy.value = false;
    permission.value = typeof Notification === "undefined" ? "default" : Notification.permission;
  }
}
const turnOn = () =>
  pushAction(async () => {
    subscription.value = await enablePush(props.request, prefs.value);
    pushMessage.value = "Notifications are on for this device.";
  });
const turnOff = () =>
  pushAction(async () => {
    await disablePush(props.request);
    subscription.value = null;
  });
const savePrefs = () =>
  pushAction(async () => {
    if (subscription.value) await updatePushPrefs(props.request, subscription.value, prefs.value);
  });
const test = () =>
  pushAction(async () => {
    const { sent } = await props.request("/push/test", "POST", {});
    pushMessage.value = sent ? "Test sent. It should arrive in a few seconds." : "This device is not registered.";
  });
const permissionBlocked = computed(() => permission.value === "denied");

onMounted(() => { void pushAction(refreshPush); });
</script>

<template>
  <h2 class="section-label">Notifications</h2>
  <div class="card">
    <div class="card-row">
      <span class="setting-icon"><Icon name="bell" :size="16" /></span>
      <div class="grow">
        <div class="row-title">Push notifications</div>
        <div class="row-sub">
          <template v-if="support === 'insecure'">Needs HTTPS. Open the console through your tunnel's https:// address.</template>
          <template v-else-if="support === 'needs-install'">On iPhone and iPad, add LitePaseo to your Home Screen first, then open it from there.</template>
          <template v-else-if="support === 'unsupported'">This browser cannot receive push notifications.</template>
          <template v-else-if="permissionBlocked">Blocked in this browser's site settings. Allow notifications there, then return.</template>
          <template v-else-if="subscription">On for this device. Arrives even when the app is closed.</template>
          <template v-else>Get told when an agent needs you or a turn finishes, even with the app closed.</template>
        </div>
      </div>
      <button v-if="support === 'supported' && !subscription && !permissionBlocked" class="btn btn-primary" :disabled="pushBusy" @click="turnOn">
        Turn on
      </button>
      <button v-else-if="subscription" class="btn btn-outline" :disabled="pushBusy" @click="turnOff">Turn off</button>
    </div>
    <template v-if="subscription">
      <label class="card-row switch-row">
        <div class="grow">
          <div class="row-title">When an agent needs your input</div>
          <div class="row-sub">Permission requests and questions</div>
        </div>
        <input v-model="prefs.attention" class="switch" type="checkbox" :disabled="pushBusy" @change="savePrefs" />
      </label>
      <label class="card-row switch-row">
        <div class="grow">
          <div class="row-title">When a turn fails</div>
          <div class="row-sub">Errors and failed runs</div>
        </div>
        <input v-model="prefs.failures" class="switch" type="checkbox" :disabled="pushBusy" @change="savePrefs" />
      </label>
      <label class="card-row switch-row">
        <div class="grow">
          <div class="row-title">When a turn finishes</div>
          <div class="row-sub">Completed replies</div>
        </div>
        <input v-model="prefs.turns" class="switch" type="checkbox" :disabled="pushBusy" @change="savePrefs" />
      </label>
      <div class="card-row">
        <div class="grow row-sub">Not sent while you are viewing that conversation on any device.</div>
        <button class="btn btn-outline" :disabled="pushBusy" @click="test">Send a test</button>
      </div>
    </template>
  </div>
  <p v-if="pushMessage" class="setting-note" role="status">{{ pushMessage }}</p>
  <p v-if="pushError" class="setting-note is-error" role="alert">{{ pushError }}</p>
</template>
