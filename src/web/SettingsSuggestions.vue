<script setup lang="ts">
import { onMounted, ref } from "vue";
import type { Api } from "./use-api.ts";
import Icon from "./Icon.vue";
import { confirmAction } from "./confirm.ts";

const props = defineProps<{ request: Api }>();
const emit = defineEmits<{ suggestionsChanged: [configured: boolean] }>();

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

onMounted(() => { void suggestionAction(async () => showSuggestion(await props.request("/next-suggestion"))); });
</script>

<template>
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
</template>
