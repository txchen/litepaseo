<script setup lang="ts">
import { ref, watch } from "vue";
import type { HostState } from "../shared/wire.ts";
import Icon from "./Icon.vue";
import type { Api } from "./use-api.ts";
import {
  DARK_THEMES,
  LIGHT_THEMES,
  applyDarkTheme,
  applyLightTheme,
  applyTheme,
  darkTheme,
  isDark,
  lightTheme,
  theme,
} from "./theme.ts";
import { prefs as uiPrefs } from "./preferences.ts";
import { install, installed, installPrompt, isIOS } from "./pwa.ts";
import SettingsNotifications from "./SettingsNotifications.vue";
import SettingsSecurity from "./SettingsSecurity.vue";
import SettingsSuggestions from "./SettingsSuggestions.vue";
import SettingsVoice from "./SettingsVoice.vue";

const props = defineProps<{
  request: Api;
  hosts: HostState[];
  totpEnabled: boolean;
  instanceName: string;
  onSuggestionsChanged?: (state: { suggestions: boolean; autoTitle: boolean; reset?: boolean }) => void;
}>();
const emit = defineEmits<{ openHosts: []; openHostSettings: [host: { id: string; label: string }]; instanceChanged: [name: string]; back: []; signedOut: []; totpChanged: [enabled: boolean]; dictationChanged: [configured: boolean] }>();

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

const installing = ref(false);
async function installNow() {
  installing.value = true;
  try {
    await install();
  } finally {
    installing.value = false;
  }
}

function stepThemeRadio<Id extends string>(
  event: KeyboardEvent,
  list: { id: Id }[],
  current: Id,
  apply: (id: Id) => void,
) {
  const index = list.findIndex((item) => item.id === current);
  if (index < 0) return;
  let next = index;
  if (event.key === "ArrowRight" || event.key === "ArrowDown") next = (index + 1) % list.length;
  else if (event.key === "ArrowLeft" || event.key === "ArrowUp") next = (index - 1 + list.length) % list.length;
  else if (event.key === "Home") next = 0;
  else if (event.key === "End") next = list.length - 1;
  else return;
  event.preventDefault();
  apply(list[next]!.id);
  const group = event.currentTarget as HTMLElement | null;
  group?.querySelectorAll<HTMLButtonElement>('[role="radio"]')[next]?.focus();
}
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
          <div class="grow"><div class="row-title">Mode</div></div>
          <div class="segmented segmented-sm" role="radiogroup" aria-label="Theme">
            <button v-for="t in (['system', 'light', 'dark'] as const)" :key="t" role="radio" :aria-checked="theme === t" :class="{ chosen: theme === t }" @click="applyTheme(t)">
              {{ t === "system" ? "System" : t === "light" ? "Light" : "Dark" }}
            </button>
          </div>
        </div>
        <div class="card-row theme-picker-row">
          <div class="grow">
            <div class="theme-picker-head">
              <span class="row-title">Light theme</span>
              <span v-if="!isDark" class="pill pill-current">Active</span>
            </div>
            <div
              class="theme-picker-grid"
              role="radiogroup"
              aria-label="Light theme"
              @keydown="stepThemeRadio($event, LIGHT_THEMES, lightTheme, applyLightTheme)"
            >
              <button
                v-for="t in LIGHT_THEMES"
                :key="t.id"
                type="button"
                role="radio"
                class="theme-option"
                :class="{ chosen: lightTheme === t.id }"
                :tabindex="lightTheme === t.id ? 0 : -1"
                :aria-checked="lightTheme === t.id"
                @click="applyLightTheme(t.id)"
              >
                <span class="theme-mini" aria-hidden="true">
                  <span class="theme-mini-side" :style="{ background: t.preview.sidebar, borderColor: t.preview.border }">
                    <span class="theme-mini-bar" :style="{ width: '70%', background: t.preview.fg, opacity: 0.65 }"></span>
                    <span class="theme-mini-bar" :style="{ width: '88%', background: t.preview.muted, opacity: 0.45 }"></span>
                    <span class="theme-mini-bar" :style="{ width: '56%', background: t.preview.muted, opacity: 0.35 }"></span>
                  </span>
                  <span class="theme-mini-main" :style="{ background: t.preview.surface }">
                    <span class="theme-mini-bubble" :style="{ background: t.preview.bubble }"></span>
                    <span class="theme-mini-bar" :style="{ width: '86%', background: t.preview.fg, opacity: 0.78 }"></span>
                    <span class="theme-mini-foot">
                      <span class="theme-mini-code" :style="{ background: t.preview.code, borderColor: t.preview.border }"></span>
                      <span class="theme-mini-dot" :style="{ background: t.preview.accent }"></span>
                    </span>
                  </span>
                </span>
                <span class="theme-option-text">
                  <span class="theme-option-name">{{ t.label }}</span>
                  <span class="row-sub">{{ t.note }}</span>
                </span>
              </button>
            </div>
          </div>
        </div>
        <div class="card-row theme-picker-row">
          <div class="grow">
            <div class="theme-picker-head">
              <span class="row-title">Dark theme</span>
              <span v-if="isDark" class="pill pill-current">Active</span>
            </div>
            <div
              class="theme-picker-grid"
              role="radiogroup"
              aria-label="Dark theme"
              @keydown="stepThemeRadio($event, DARK_THEMES, darkTheme, applyDarkTheme)"
            >
              <button
                v-for="t in DARK_THEMES"
                :key="t.id"
                type="button"
                role="radio"
                class="theme-option"
                :class="{ chosen: darkTheme === t.id }"
                :tabindex="darkTheme === t.id ? 0 : -1"
                :aria-checked="darkTheme === t.id"
                @click="applyDarkTheme(t.id)"
              >
                <span class="theme-mini" aria-hidden="true">
                  <span class="theme-mini-side" :style="{ background: t.preview.sidebar, borderColor: t.preview.border }">
                    <span class="theme-mini-bar" :style="{ width: '70%', background: t.preview.fg, opacity: 0.65 }"></span>
                    <span class="theme-mini-bar" :style="{ width: '88%', background: t.preview.muted, opacity: 0.45 }"></span>
                    <span class="theme-mini-bar" :style="{ width: '56%', background: t.preview.muted, opacity: 0.35 }"></span>
                  </span>
                  <span class="theme-mini-main" :style="{ background: t.preview.surface }">
                    <span class="theme-mini-bubble" :style="{ background: t.preview.bubble }"></span>
                    <span class="theme-mini-bar" :style="{ width: '86%', background: t.preview.fg, opacity: 0.78 }"></span>
                    <span class="theme-mini-foot">
                      <span class="theme-mini-code" :style="{ background: t.preview.code, borderColor: t.preview.border }"></span>
                      <span class="theme-mini-dot" :style="{ background: t.preview.accent }"></span>
                    </span>
                  </span>
                </span>
                <span class="theme-option-text">
                  <span class="theme-option-name">{{ t.label }}</span>
                  <span class="row-sub">{{ t.note }}</span>
                </span>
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

      <SettingsNotifications :request="request" />
      <SettingsVoice :request="request" @dictation-changed="emit('dictationChanged', $event)" />
      <SettingsSuggestions :request="request" :on-suggestions-changed="onSuggestionsChanged" />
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

      <SettingsSecurity :request="request" :totp-enabled="totpEnabled" @signed-out="emit('signedOut')" @totp-changed="emit('totpChanged', $event)" />
    </div>
  </section>
</template>
