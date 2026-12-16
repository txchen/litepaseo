<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import type { HostState } from "../shared/wire.ts";
import Icon from "./Icon.vue";
import { confirmAction } from "./confirm.ts";
import { PALETTES, applyPalette, applyTheme, palette, theme } from "./theme.ts";
import { prefs as uiPrefs } from "./preferences.ts";
import {
  currentSubscription,
  disablePush,
  enablePush,
  install,
  installed,
  installPrompt,
  isIOS,
  pushSupport,
  updatePushPrefs,
  type PushPrefs,
} from "./pwa.ts";

const props = defineProps<{
  request: (path: string, method?: string, body?: unknown) => Promise<any>;
  hosts: HostState[];
  totpEnabled: boolean;
  instanceName: string;
}>();
const emit = defineEmits<{ openHosts: []; openHostSettings: [host: { id: string; label: string }]; instanceChanged: [name: string]; back: []; signedOut: []; totpChanged: [enabled: boolean]; dictationChanged: [configured: boolean]; suggestionsChanged: [configured: boolean] }>();

const nameDraft = ref(props.instanceName);
const nameBusy = ref(false), nameError = ref(""), nameSaved = ref(false);
watch(() => props.instanceName, (name, previous) => { if (nameDraft.value === previous) nameDraft.value = name; });
watch(nameDraft, () => { nameSaved.value = false; }, { flush: "sync" });
async function saveInstance() {
  nameBusy.value = true; nameError.value = ""; nameSaved.value = false;
  try {
    const result = await props.request("/instance", "PUT", { name: nameDraft.value });
    nameDraft.value = result.name; emit("instanceChanged", result.name);
    nameSaved.value = true;
  } catch(e) { nameError.value = (e as Error).message; }
  finally { nameBusy.value = false; }
}

// ---- voice input -----------------------------------------------------------------------------
type VoiceSettings = { configured: boolean; baseUrl: string; model: string; languages: string[]; keywords: string[]; keyHint: string };
const voice = ref<VoiceSettings | null>(null);
const voiceForm = ref({ baseUrl: "", apiKey: "", model: "", languages: "", keywords: "" });
/** Languages: commas or spaces. Vocabulary: one term per line or comma (terms may contain spaces). */
const list = (text: string, separator: RegExp) => text.split(separator).map((s) => s.trim()).filter(Boolean);
const voiceEditing = ref(false);
const voiceBusy = ref(false);
const voiceError = ref("");
const voiceMessage = ref("");
function showVoice(settings: VoiceSettings) {
  voice.value = settings;
  voiceForm.value = { baseUrl: settings.baseUrl, apiKey: "", model: settings.model, languages: settings.languages.join(", "), keywords: settings.keywords.join("\n") };
  emit("dictationChanged", settings.configured);
}
async function voiceAction(fn: () => Promise<void>) {
  voiceBusy.value = true;
  voiceError.value = voiceMessage.value = "";
  try {
    await fn();
  } catch (e) {
    voiceError.value = (e as Error).message;
  } finally {
    voiceBusy.value = false;
  }
}
const saveVoice = () =>
  voiceAction(async () => {
    const f = voiceForm.value;
    showVoice(await props.request("/dictation", "PUT", {
      baseUrl: f.baseUrl, apiKey: f.apiKey, model: f.model,
      languages: list(f.languages, /[,\s]+/), keywords: list(f.keywords, /[,\n]+/),
    }));
    voiceEditing.value = false;
    voiceMessage.value = "Saved. The microphone button is in the composer.";
  });
const removeVoice = () =>
  voiceAction(async () => {
    if (!(await confirmAction({ title: "Remove the transcription service?", message: "Voice input turns off on every device.", confirmLabel: "Remove", danger: true }))) return;
    showVoice(await props.request("/dictation", "DELETE"));
    voiceEditing.value = false;
  });
function cancelVoice() {
  if (voice.value) showVoice(voice.value);
  voiceEditing.value = false;
  voiceError.value = "";
}

// ---- next message suggestions ---------------------------------------------------------------
type SuggestionSettings = { configured: boolean; baseUrl: string; model: string; keyHint: string };
const suggestion = ref<SuggestionSettings | null>(null);
const suggestionForm = ref({ baseUrl: "", apiKey: "", model: "" });
const suggestionEditing = ref(false);
const suggestionBusy = ref(false);
const suggestionError = ref("");
const suggestionMessage = ref("");
function showSuggestion(settings: SuggestionSettings) {
  suggestion.value = settings;
  suggestionForm.value = { baseUrl: settings.baseUrl, apiKey: "", model: settings.model };
  emit("suggestionsChanged", settings.configured);
}
async function suggestionAction(fn: () => Promise<void>) {
  suggestionBusy.value = true;
  suggestionError.value = suggestionMessage.value = "";
  try {
    await fn();
  } catch (e) {
    suggestionError.value = (e as Error).message;
  } finally {
    suggestionBusy.value = false;
  }
}
const saveSuggestion = () =>
  suggestionAction(async () => {
    const f = suggestionForm.value;
    showSuggestion(await props.request("/next-suggestion", "PUT", { baseUrl: f.baseUrl, apiKey: f.apiKey, model: f.model }));
    suggestionEditing.value = false;
    suggestionMessage.value = "Saved. Next-message suggestions will appear after completed replies (Tab to accept).";
  });
const testSuggestion = () =>
  suggestionAction(async () => {
    const res = await props.request("/next-suggestion/test", "POST", {});
    suggestionMessage.value = `Test passed: “${res.sample}”`;
  });
const removeSuggestion = () =>
  suggestionAction(async () => {
    if (!(await confirmAction({ title: "Remove the suggestion service?", message: "Next-message suggestions turn off on every device.", confirmLabel: "Remove", danger: true }))) return;
    showSuggestion(await props.request("/next-suggestion", "DELETE"));
    suggestionEditing.value = false;
  });
function cancelSuggestion() {
  if (suggestion.value) showSuggestion(suggestion.value);
  suggestionEditing.value = false;
  suggestionError.value = "";
}

// ---- notifications ---------------------------------------------------------------------------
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

// ---- install ---------------------------------------------------------------------------------
const installing = ref(false);
async function installNow() {
  installing.value = true;
  try {
    await install();
  } finally {
    installing.value = false;
  }
}

// ---- security --------------------------------------------------------------------------------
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
const permissionBlocked = computed(() => permission.value === "denied");

onMounted(() => {
  void refreshPush().catch(() => {});
  void loadDevices().catch(() => {});
  void props.request("/dictation").then(showVoice).catch(() => {});
  void props.request("/next-suggestion").then(showSuggestion).catch(() => {});
});
</script>

<template>
  <section class="page">
    <header class="page-head">
      <button class="icon-btn back" aria-label="Back" @click="emit('back')"><Icon name="back" :size="18" /></button>
      <div>
        <h1>Settings</h1>
        <p class="subtle">Appearance, notifications, the app on your phone, and who can sign in.</p>
      </div>
    </header>
    <div class="page-body">
      <h2 class="section-label">Instance</h2>
      <form class="card form-card" @submit.prevent="saveInstance">
        <label class="field"><span>Instance name</span><input v-model="nameDraft" maxlength="64" placeholder="LitePaseo" :disabled="nameBusy" /></label>
        <p class="subtle">Shown in browser tabs and the sidebar for everyone using this instance. Leave blank to use LitePaseo.</p>
        <div class="form-actions"><button class="btn btn-primary" :disabled="nameBusy || nameDraft === instanceName">{{ nameBusy ? 'Saving…' : 'Save instance name' }}</button></div>
        <p v-if="nameError" class="setting-note is-error" role="alert">{{ nameError }}</p><p v-if="nameSaved" class="setting-note" role="status">Instance name saved.</p>
      </form>
      <h2 class="section-label">Host settings</h2>
      <div class="card">
        <div v-for="host in hosts" :key="host.id" class="card-row">
          <span class="status-dot" :class="host.state === 'connected' ? 'is-idle-ok' : 'is-offline'"></span>
          <div class="grow"><div class="row-title">{{ host.label }}</div><div class="row-sub">{{ host.state === 'connected' && host.version ? `Paseo ${host.version}` : host.state }}</div></div>
          <button class="btn btn-outline" :disabled="host.state !== 'connected'" @click="emit('openHostSettings', host)">Settings</button>
        </div>
        <div v-if="!hosts.length" class="card-row"><span class="grow row-sub">Add a host to configure its daemon.</span><button class="btn btn-outline" @click="emit('openHosts')">Hosts</button></div>
      </div>
      <h2 class="section-label">Appearance</h2>
      <div class="card">
        <div class="card-row">
          <span class="setting-icon"><Icon name="sun" :size="16" /></span>
          <div class="grow"><div class="row-title">Theme</div></div>
          <div class="segmented segmented-sm" role="radiogroup" aria-label="Theme">
            <button v-for="t in (['system', 'light', 'dark'] as const)" :key="t" role="radio" :aria-checked="theme === t" :class="{ chosen: theme === t }" @click="applyTheme(t)">
              {{ t === "system" ? "System" : t === "light" ? "Light" : "Dark" }}
            </button>
          </div>
        </div>
        <div class="card-row palette-row">
          <span class="setting-icon"><Icon name="sparkle" :size="16" /></span>
          <div class="grow">
            <div class="row-title">Colour</div>
            <div class="palette-grid" role="radiogroup" aria-label="Colour palette">
              <button
                v-for="p in PALETTES"
                :key="p.id"
                type="button"
                role="radio"
                class="palette-option"
                :class="{ chosen: palette === p.id }"
                :aria-checked="palette === p.id"
                @click="applyPalette(p.id)"
              >
                <span class="palette-swatch"><span :style="{ background: p.swatch[0] }"></span><span :style="{ background: p.swatch[1] }"></span></span>
                <span class="palette-text"><span class="palette-name">{{ p.label }}</span><span class="row-sub">{{ p.note }}</span></span>
              </button>
            </div>
          </div>
        </div>
      </div>

      <h2 class="section-label">Reading &amp; Chat</h2>
      <div class="card">
        <div class="card-row">
          <div class="grow"><div class="row-title">Content width</div><div class="row-sub">Resize conversations and composer to fit your screen.</div></div>
          <div class="segmented segmented-sm" role="radiogroup" aria-label="Content width">
            <button v-for="w in (['default', 'wide', 'full'] as const)" :key="w" type="button" role="radio" :aria-checked="uiPrefs.contentWidth === w" :class="{ chosen: uiPrefs.contentWidth === w }" @click="uiPrefs.contentWidth = w">
              {{ w === 'default' ? 'Default' : w === 'wide' ? 'Wide' : 'Full' }}
            </button>
          </div>
        </div>
        <div class="card-row">
          <div class="grow"><div class="row-title">Text size</div><div class="row-sub">Adjust conversation and code text size.</div></div>
          <div class="segmented segmented-sm" role="radiogroup" aria-label="Text size">
            <button v-for="s in (['small', 'default', 'large'] as const)" :key="s" type="button" role="radio" :aria-checked="uiPrefs.fontSize === s" :class="{ chosen: uiPrefs.fontSize === s }" @click="uiPrefs.fontSize = s">
              {{ s === 'small' ? 'Small' : s === 'default' ? 'Default' : 'Large' }}
            </button>
          </div>
        </div>
        <div class="card-row">
          <div class="grow"><div class="row-title">Send shortcut</div><div class="row-sub">Desktop keyboard shortcut to submit messages (touch keyboards keep Enter for new lines).</div></div>
          <div class="segmented segmented-sm" role="radiogroup" aria-label="Send shortcut">
            <button type="button" role="radio" :aria-checked="uiPrefs.sendShortcut === 'enter'" :class="{ chosen: uiPrefs.sendShortcut === 'enter' }" @click="uiPrefs.sendShortcut = 'enter'">Enter</button>
            <button type="button" role="radio" :aria-checked="uiPrefs.sendShortcut === 'mod-enter'" :class="{ chosen: uiPrefs.sendShortcut === 'mod-enter' }" @click="uiPrefs.sendShortcut = 'mod-enter'">⌘/Ctrl+Enter</button>
          </div>
        </div>
        <div class="card-row">
          <div class="grow"><div class="row-title">Default delivery while running</div><div class="row-sub">Falls back to Queue when a provider does not support native steering.</div></div>
          <div class="segmented segmented-sm" role="radiogroup" aria-label="Default delivery mode">
            <button v-for="m in (['auto', 'steer', 'queue', 'interrupt'] as const)" :key="m" type="button" role="radio" :aria-checked="uiPrefs.defaultDeliveryMode === m" :class="{ chosen: uiPrefs.defaultDeliveryMode === m }" @click="uiPrefs.defaultDeliveryMode = m">
              {{ m === 'auto' ? 'Auto' : m === 'steer' ? 'Steer' : m === 'queue' ? 'Queue' : 'Interrupt' }}
            </button>
          </div>
        </div>
        <div class="card-row">
          <div class="grow"><div class="row-title">Chat detail</div><div class="row-sub">Show full timeline, summarize turn work and edited files, or show only prompts and final replies.</div></div>
          <div class="segmented segmented-sm" role="radiogroup" aria-label="Chat detail">
            <button type="button" role="radio" :aria-checked="uiPrefs.chatDensity === 'full'" :class="{ chosen: uiPrefs.chatDensity === 'full' }" @click="uiPrefs.chatDensity = 'full'">Full</button>
            <button type="button" role="radio" :aria-checked="uiPrefs.chatDensity === 'collapse-tools'" :class="{ chosen: uiPrefs.chatDensity === 'collapse-tools' }" @click="uiPrefs.chatDensity = 'collapse-tools'">Compact</button>
            <button type="button" role="radio" :aria-checked="uiPrefs.chatDensity === 'collapse-turns'" :class="{ chosen: uiPrefs.chatDensity === 'collapse-turns' }" @click="uiPrefs.chatDensity = 'collapse-turns'">Replies</button>
          </div>
        </div>
        <label class="card-row switch-row">
          <div class="grow"><div class="row-title">Auto-expand thinking</div><div class="row-sub">Open reasoning blocks automatically as they appear.</div></div>
          <input v-model="uiPrefs.autoExpandReasoning" class="switch" type="checkbox" />
        </label>
        <label class="card-row switch-row">
          <div class="grow"><div class="row-title">Auto-expand failed tools</div><div class="row-sub">Show failed tool output inline unless you closed that call.</div></div>
          <input v-model="uiPrefs.autoExpandFailedTools" class="switch" type="checkbox" />
        </label>
        <label class="card-row switch-row">
          <div class="grow"><div class="row-title">Open block details on touch</div><div class="row-sub">Tap a tool, thinking block, or plan to open details. Tap the leading icon to expand tools and thinking inline.</div></div>
          <input v-model="uiPrefs.touchOpenBlockDetails" class="switch" type="checkbox" />
        </label>
        <label class="card-row switch-row">
          <div class="grow"><div class="row-title">Chat outline rail</div><div class="row-sub">Show the prompt jump rail on wide screens.</div></div>
          <input v-model="uiPrefs.showChatOutline" class="switch" type="checkbox" />
        </label>
        <label class="card-row switch-row">
          <div class="grow"><div class="row-title">Desktop hover previews</div><div class="row-sub">Preview links and collapsed tool and reasoning rows on hover.</div></div>
          <input v-model="uiPrefs.linkHoverPreviews" class="switch" type="checkbox" />
        </label>
        <label class="card-row switch-row">
          <div class="grow"><div class="row-title">Interactive UI in new sessions</div><div class="row-sub">Teach new agents to render sandboxed <code>```app</code> views (~170 tokens). Existing threads can always use <code>/ui</code>.</div></div>
          <input v-model="uiPrefs.genUiNewSessions" class="switch" type="checkbox" />
        </label>
        <div class="card-row">
          <div class="grow"><div class="row-title">Interactive view send actions</div><div class="row-sub">Confirm before sending a message triggered inside a sandboxed view, or always fill the composer instead.</div></div>
          <div class="segmented segmented-sm" role="radiogroup" aria-label="Interactive view send policy">
            <button type="button" role="radio" :aria-checked="uiPrefs.genUiSendPolicy === 'confirm'" :class="{ chosen: uiPrefs.genUiSendPolicy === 'confirm' }" @click="uiPrefs.genUiSendPolicy = 'confirm'">Confirm</button>
            <button type="button" role="radio" :aria-checked="uiPrefs.genUiSendPolicy === 'draft-only'" :class="{ chosen: uiPrefs.genUiSendPolicy === 'draft-only' }" @click="uiPrefs.genUiSendPolicy = 'draft-only'">Draft only</button>
          </div>
        </div>
      </div>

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

      <h2 class="section-label">Voice input</h2>
      <div class="card">
        <div class="card-row">
          <span class="setting-icon"><Icon name="mic" :size="16" /></span>
          <div class="grow">
            <div class="row-title">Transcription service</div>
            <div class="row-sub">
              <template v-if="voice?.configured">{{ voice.model }} · {{ voice.baseUrl.replace(/^https?:\/\//, "") }} · key {{ voice.keyHint }}{{ voice.languages.length ? " · " + voice.languages.join(", ") : "" }}{{ voice.keywords.length ? ` · ${voice.keywords.length} terms` : "" }}</template>
              <template v-else>Any OpenAI-compatible speech-to-text API. Set it once here and the microphone works for every host.</template>
            </div>
          </div>
          <button v-if="!voiceEditing" class="btn btn-outline" :disabled="voiceBusy || !voice" @click="voiceEditing = true">
            {{ voice?.configured ? "Edit" : "Set up" }}
          </button>
        </div>
        <form v-if="voiceEditing" class="card-row voice-form" @submit.prevent="saveVoice">
          <label class="field"><span>Base URL</span>
            <input v-model="voiceForm.baseUrl" placeholder="https://api.openai.com/v1" autocomplete="off" spellcheck="false" />
          </label>
          <label class="field"><span>API key</span>
            <input
              v-model="voiceForm.apiKey"
              type="password"
              autocomplete="off"
              :placeholder="voice?.configured ? 'Unchanged (' + voice.keyHint + ')' : 'sk-…'"
              :required="!voice?.configured"
            />
          </label>
          <div class="field-grid">
            <label class="field"><span>Model</span>
              <input v-model="voiceForm.model" placeholder="gpt-transcribe" autocomplete="off" spellcheck="false" />
            </label>
            <label class="field"><span>Languages</span>
              <input v-model="voiceForm.languages" placeholder="Detect (or zh, en)" maxlength="80" autocomplete="off" spellcheck="false" />
            </label>
          </div>
          <label class="field"><span>Vocabulary</span>
            <textarea v-model="voiceForm.keywords" rows="3" placeholder="LitePaseo&#10;Claude Code&#10;pnpm" spellcheck="false"></textarea>
          </label>
          <p class="row-sub">
            The key stays on this server; browsers never see it. List every language you mix while speaking. Vocabulary is names and
            terms to spell right, one per line. gpt-transcribe gets both as hints; Whisper-style models get one language and the terms as a prompt.
          </p>
          <div class="form-actions">
            <button v-if="voice?.configured" type="button" class="btn btn-ghost voice-remove" :disabled="voiceBusy" @click="removeVoice">Remove</button>
            <button type="button" class="btn btn-ghost" :disabled="voiceBusy" @click="cancelVoice">Cancel</button>
            <button class="btn btn-primary" :disabled="voiceBusy">Save</button>
          </div>
        </form>
      </div>
      <p v-if="voiceMessage" class="setting-note" role="status">{{ voiceMessage }}</p>
      <p v-if="voiceError" class="setting-note is-error" role="alert">{{ voiceError }}</p>

      <h2 class="section-label">Next message suggestions</h2>
      <div class="card">
        <div class="card-row">
          <span class="setting-icon"><Icon name="sparkle" :size="16" /></span>
          <div class="grow">
            <div class="row-title">Prediction service</div>
            <div class="row-sub">
              <template v-if="suggestion?.configured">{{ suggestion.model }} · {{ suggestion.baseUrl.replace(/^https?:\/\//, "") }} · key {{ suggestion.keyHint }}</template>
              <template v-else>Any OpenAI-compatible chat API. Predicts one editable next message after each reply without any daemon plugin.</template>
            </div>
          </div>
          <button v-if="!suggestionEditing && suggestion?.configured" class="btn btn-ghost" :disabled="suggestionBusy" @click="testSuggestion">
            {{ suggestionBusy ? "Testing…" : "Test" }}
          </button>
          <button v-if="!suggestionEditing" class="btn btn-outline" :disabled="suggestionBusy || !suggestion" @click="suggestionEditing = true">
            {{ suggestion?.configured ? "Edit" : "Configure" }}
          </button>
        </div>
        <form v-if="suggestionEditing" class="card-row voice-form" @submit.prevent="saveSuggestion">
          <label class="field"><span>Base URL</span>
            <input v-model="suggestionForm.baseUrl" placeholder="https://api.openai.com/v1" autocomplete="off" spellcheck="false" />
          </label>
          <div class="field-grid">
            <label class="field"><span>API key</span>
              <input
                v-model="suggestionForm.apiKey"
                type="password"
                autocomplete="off"
                :placeholder="suggestion?.configured ? 'Unchanged (' + suggestion.keyHint + ')' : 'sk-…'"
                :required="!suggestion?.configured"
              />
            </label>
            <label class="field"><span>Model</span>
              <input v-model="suggestionForm.model" placeholder="gpt-4o-mini" autocomplete="off" spellcheck="false" />
            </label>
          </div>
          <p class="row-sub">
            The key stays on this server; browsers never see it. Only the visible recent user and assistant messages of the open conversation are sent on demand (no tool outputs, reasoning, or attachments).
          </p>
          <div class="form-actions">
            <button v-if="suggestion?.configured" type="button" class="btn btn-ghost voice-remove" :disabled="suggestionBusy" @click="removeSuggestion">Remove</button>
            <button type="button" class="btn btn-ghost" :disabled="suggestionBusy" @click="cancelSuggestion">Cancel</button>
            <button class="btn btn-primary" :disabled="suggestionBusy">Save</button>
          </div>
        </form>
      </div>
      <p v-if="suggestionMessage" class="setting-note" role="status">{{ suggestionMessage }}</p>
      <p v-if="suggestionError" class="setting-note is-error" role="alert">{{ suggestionError }}</p>

      <h2 class="section-label">App</h2>
      <div class="card">
        <div class="card-row">
          <span class="setting-icon"><Icon name="phone" :size="16" /></span>
          <div class="grow">
            <div class="row-title">Install LitePaseo</div>
            <div class="row-sub">
              <template v-if="installed">Installed. You are using the app.</template>
              <template v-else-if="installPrompt">Full screen, its own icon, and notifications.</template>
              <template v-else-if="isIOS">In Safari, tap Share, then “Add to Home Screen”.</template>
              <template v-else>Use your browser's menu: “Install app” or “Add to Home screen”.</template>
            </div>
          </div>
          <button v-if="installPrompt && !installed" class="btn btn-primary" :disabled="installing" @click="installNow">Install</button>
        </div>
      </div>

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
    </div>
  </section>
</template>
