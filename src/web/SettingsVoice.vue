<script setup lang="ts">
import { onMounted, ref } from "vue";
import type { Api } from "./use-api.ts";
import Icon from "./Icon.vue";
import { confirmAction } from "./confirm.ts";

const props = defineProps<{ request: Api }>();
const emit = defineEmits<{ dictationChanged: [configured: boolean] }>();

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

onMounted(() => { void voiceAction(async () => showVoice(await props.request("/dictation"))); });
</script>

<template>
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
</template>
