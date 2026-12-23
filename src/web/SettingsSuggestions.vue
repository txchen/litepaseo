<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import type { Api } from "./use-api.ts";
import Icon from "./Icon.vue";
import { confirmAction } from "./confirm.ts";

const props = defineProps<{
  request: Api;
  onSuggestionsChanged?: (state: { suggestions: boolean; autoTitle: boolean; reset?: boolean }) => void;
}>();

type Provider = "openai" | "pi";
type BusyAction = "loading" | "saving" | "toggling" | "testing" | "removing" | null;
type SuggestionSettings = {
  configured: boolean;
  provider?: Provider;
  baseUrl: string;
  model: string;
  btwModel?: string;
  keyHint: string;
  autoSuggestions?: boolean;
  autoTitle?: boolean;
};
type PiStatus = {
  available: boolean;
  version?: string;
  models: string[];
  modelsError?: string;
  error?: string;
};

const CUSTOM_MODEL = "__custom__";
const suggestion = ref<SuggestionSettings | null>(null);
const suggestionsSwitch = ref(false);
const autoTitleSwitch = ref(false);
const suggestionForm = ref({
  provider: "openai" as Provider,
  baseUrl: "",
  apiKey: "",
  openaiModel: "",
  openaiBtwModel: "",
  piModel: "",
  piBtwModel: "",
  customPiModel: false,
  autoSuggestions: true,
  autoTitle: true,
});
const suggestionEditing = ref(false);
const busyAction = ref<BusyAction>(null);
const suggestionBusy = computed(() => busyAction.value !== null);
const suggestionError = ref("");
const suggestionMessage = ref("");
const piStatus = ref<PiStatus | null>(null);
const piLoading = ref(false);
let piProbeNonce = 0;

const piModelGroups = computed(() => {
  const models = piStatus.value?.models ?? [];
  const groups = new Map<string, string[]>();
  for (const id of models) {
    const slash = id.indexOf("/");
    const provider = slash > 0 ? id.slice(0, slash) : "Other";
    const list = groups.get(provider);
    if (list) list.push(id);
    else groups.set(provider, [id]);
  }
  return [...groups.entries()].map(([provider, list]) => ({ provider, models: list }));
});

const piSelectValue = computed({
  get: () => {
    if (suggestionForm.value.customPiModel) return CUSTOM_MODEL;
    const current = suggestionForm.value.piModel;
    if (!current) return "";
    return piStatus.value?.models.includes(current) ? current : CUSTOM_MODEL;
  },
  set: (value: string) => {
    if (value === CUSTOM_MODEL) {
      suggestionForm.value.customPiModel = true;
    } else {
      suggestionForm.value.customPiModel = false;
      suggestionForm.value.piModel = value;
    }
  },
});

const showCustomPiInput = computed(() => {
  if (!piStatus.value?.models.length) return true;
  return piSelectValue.value === CUSTOM_MODEL;
});

const currentProvider = computed<Provider>(() => suggestion.value?.provider ?? "openai");
const autoSuggestionsOn = computed(() => !!suggestion.value?.configured && suggestion.value.autoSuggestions !== false);
const autoTitleOn = computed(() => !!suggestion.value?.configured && suggestion.value.autoTitle !== false);
const switchingAwayFromOpenAI = computed(
  () => !!suggestion.value?.configured && currentProvider.value === "openai" && suggestionForm.value.provider === "pi",
);

const canSave = computed(() => {
  if (suggestionBusy.value) return false;
  const f = suggestionForm.value;
  if (f.provider !== "pi") return true;
  const saved = suggestion.value;
  const isOnlyDisabling =
    !!saved?.configured &&
    currentProvider.value === "pi" &&
    saved.model === f.piModel.trim() &&
    (saved.btwModel ?? "") === f.piBtwModel.trim() &&
    (!f.autoSuggestions || autoSuggestionsOn.value) &&
    (!f.autoTitle || autoTitleOn.value);
  if (isOnlyDisabling) return true;
  return !piLoading.value && !!piStatus.value?.available;
});

function showSuggestion(settings: SuggestionSettings, reset = false) {
  const normalized: SuggestionSettings = {
    ...settings,
    provider: settings.provider ?? "openai",
    autoSuggestions: settings.configured ? settings.autoSuggestions !== false : false,
    autoTitle: settings.configured ? settings.autoTitle !== false : false,
  };
  suggestion.value = normalized;
  suggestionsSwitch.value = normalized.configured && normalized.autoSuggestions !== false;
  autoTitleSwitch.value = normalized.configured && normalized.autoTitle !== false;
  syncFormFromSaved(normalized);
  props.onSuggestionsChanged?.({
    suggestions: suggestionsSwitch.value,
    autoTitle: autoTitleSwitch.value,
    reset,
  });
}

function syncFormFromSaved(settings: SuggestionSettings) {
  const provider: Provider = settings.configured ? (settings.provider ?? "openai") : "openai";
  suggestionForm.value = {
    provider,
    baseUrl: settings.baseUrl || "https://api.openai.com/v1",
    apiKey: "",
    openaiModel: provider === "openai" ? (settings.model || "gpt-4o-mini") : "gpt-4o-mini",
    openaiBtwModel: provider === "openai" ? (settings.btwModel || "") : "",
    piModel: provider === "pi" ? settings.model : "",
    piBtwModel: provider === "pi" ? (settings.btwModel || "") : "",
    customPiModel: false,
    autoSuggestions: settings.configured ? settings.autoSuggestions !== false : true,
    autoTitle: settings.configured ? settings.autoTitle !== false : true,
  };
}

async function loadPiStatus() {
  const nonce = ++piProbeNonce;
  piLoading.value = true;
  try {
    const result = await props.request("/next-suggestion/pi", "GET", undefined, 15_000);
    if (nonce === piProbeNonce) piStatus.value = result;
  } catch (e) {
    if (nonce === piProbeNonce) piStatus.value = { available: false, models: [], error: (e as Error).message };
  } finally {
    if (nonce === piProbeNonce) piLoading.value = false;
  }
}

function startEditing() {
  suggestionError.value = suggestionMessage.value = "";
  if (suggestion.value) syncFormFromSaved(suggestion.value);
  suggestionEditing.value = true;
  // Explicit opt-in: only probe local Pi CLI when editing an already saved Pi configuration.
  if (suggestionForm.value.provider === "pi") void loadPiStatus();
}

function chooseProvider(provider: Provider) {
  if (suggestionBusy.value) return;
  suggestionForm.value.provider = provider;
  suggestionError.value = "";
  if (provider === "pi") void loadPiStatus();
}

async function runAction(kind: Exclude<BusyAction, null>, fn: () => Promise<void>) {
  busyAction.value = kind;
  suggestionError.value = suggestionMessage.value = "";
  try {
    await fn();
  } catch (e) {
    suggestionError.value = (e as Error).message;
  } finally {
    busyAction.value = null;
  }
}

const saveSuggestion = () =>
  runAction("saving", async () => {
    const f = suggestionForm.value;
    const payload = f.provider === "pi"
      ? {
          provider: "pi",
          model: f.piModel.trim(),
          btwModel: f.piBtwModel.trim(),
          autoSuggestions: f.autoSuggestions,
          autoTitle: f.autoTitle,
        }
      : {
          provider: "openai",
          baseUrl: f.baseUrl,
          apiKey: f.apiKey,
          model: f.openaiModel,
          btwModel: f.openaiBtwModel.trim(),
          autoSuggestions: f.autoSuggestions,
          autoTitle: f.autoTitle,
        };
    const saved = await props.request("/next-suggestion", "PUT", payload);
    showSuggestion(saved, true);
    suggestionEditing.value = false;
    suggestionMessage.value = saved.autoSuggestions
      ? "Saved. Next-message suggestions will appear after completed replies (Tab to accept)."
      : saved.autoTitle
        ? "Saved. Auto-title is ready from any thread menu."
        : "Saved. Both AI helper features are currently paused.";
  });

const toggleFeature = (feature: "autoSuggestions" | "autoTitle") =>
  runAction("toggling", async () => {
    const s = suggestion.value;
    if (!s?.configured) return;
    const prevSuggestions = s.autoSuggestions !== false;
    const prevTitle = s.autoTitle !== false;
    const nextSuggestions = feature === "autoSuggestions" ? suggestionsSwitch.value : prevSuggestions;
    const nextTitle = feature === "autoTitle" ? autoTitleSwitch.value : prevTitle;
    const provider: Provider = s.provider ?? "openai";
    const payload = provider === "pi"
      ? { provider: "pi", model: s.model, autoSuggestions: nextSuggestions, autoTitle: nextTitle }
      : { provider: "openai", baseUrl: s.baseUrl, model: s.model, autoSuggestions: nextSuggestions, autoTitle: nextTitle };
    try {
      showSuggestion(await props.request("/next-suggestion", "PUT", payload));
    } catch (error) {
      // Restore switch state so the checkbox always reflects the persisted server configuration.
      suggestionsSwitch.value = prevSuggestions;
      autoTitleSwitch.value = prevTitle;
      throw error;
    }
  });

const testSuggestion = () =>
  runAction("testing", async () => {
    const res = await props.request("/next-suggestion/test", "POST", {}, 30_000);
    suggestionMessage.value = `Test passed: “${res.sample}”`;
  });

const removeSuggestion = () =>
  runAction("removing", async () => {
    if (!(await confirmAction({ title: "Remove the AI helper?", message: "Next-message suggestions and auto-title turn off on every device.", confirmLabel: "Remove", danger: true }))) return;
    showSuggestion(await props.request("/next-suggestion", "DELETE"), true);
    suggestionEditing.value = false;
  });

function cancelSuggestion() {
  if (suggestion.value) showSuggestion(suggestion.value);
  suggestionEditing.value = false;
  suggestionError.value = "";
}

onMounted(() => { void runAction("loading", async () => showSuggestion(await props.request("/next-suggestion"))); });
</script>

<template>
  <h2 class="section-label">AI helper</h2>
  <div class="card">
    <div class="card-row">
      <span class="setting-icon"><Icon name="sparkle" :size="16" /></span>
      <div class="grow">
        <div class="row-title">Suggestions, auto-title &amp; /btw</div>
        <div class="row-sub">
          <template v-if="suggestion?.configured && currentProvider === 'pi'">
            Local Pi CLI · {{ suggestion.model || "Pi default model" }}
            <template v-if="suggestion.btwModel"> · /btw {{ suggestion.btwModel }}</template>
            <template v-if="!autoSuggestionsOn && !autoTitleOn"> · auto features paused</template>
          </template>
          <template v-else-if="suggestion?.configured">
            OpenAI API · {{ suggestion.model }}<template v-if="suggestion.btwModel"> · /btw {{ suggestion.btwModel }}</template> · {{ suggestion.baseUrl.replace(/^https?:\/\//, "") }} · key {{ suggestion.keyHint }}
            <template v-if="!autoSuggestionsOn && !autoTitleOn"> · auto features paused</template>
          </template>
          <template v-else>
            Powers next-message suggestions, session auto-titling, and ephemeral /btw side questions. Use an OpenAI-compatible API or your local Pi CLI without an API key.
          </template>
        </div>
      </div>
      <button v-if="!suggestionEditing && suggestion?.configured" class="btn btn-ghost" :disabled="suggestionBusy" @click="testSuggestion">
        {{ busyAction === "testing" ? "Testing…" : "Test" }}
      </button>
      <button v-if="!suggestionEditing" class="btn btn-outline" :disabled="suggestionBusy || !suggestion" @click="startEditing">
        {{ suggestion?.configured ? "Edit" : "Configure" }}
      </button>
    </div>

    <template v-if="suggestion?.configured && !suggestionEditing">
      <label class="card-row switch-row">
        <div class="grow">
          <div class="row-title">Next-message suggestions</div>
          <div class="row-sub">Predict one editable follow-up prompt after each completed reply (Tab to accept).</div>
        </div>
        <input
          v-model="suggestionsSwitch"
          class="switch"
          type="checkbox"
          :disabled="suggestionBusy"
          @change="toggleFeature('autoSuggestions')"
        />
      </label>
      <label class="card-row switch-row">
        <div class="grow">
          <div class="row-title">Auto-title sessions</div>
          <div class="row-sub">Generate a short session title on demand from a thread menu.</div>
        </div>
        <input
          v-model="autoTitleSwitch"
          class="switch"
          type="checkbox"
          :disabled="suggestionBusy"
          @change="toggleFeature('autoTitle')"
        />
      </label>
    </template>

    <form v-if="suggestionEditing" class="card-row voice-form" @submit.prevent="saveSuggestion">
      <fieldset class="ai-fieldset" :disabled="suggestionBusy">
        <div class="field">
          <span>Backend</span>
          <div class="segmented segmented-sm" role="radiogroup" aria-label="AI helper backend">
            <button
              type="button"
              role="radio"
              :aria-checked="suggestionForm.provider === 'openai'"
              :class="{ chosen: suggestionForm.provider === 'openai' }"
              @click="chooseProvider('openai')"
            >
              OpenAI-compatible API
            </button>
            <button
              type="button"
              role="radio"
              :aria-checked="suggestionForm.provider === 'pi'"
              :class="{ chosen: suggestionForm.provider === 'pi' }"
              @click="chooseProvider('pi')"
            >
              Local Pi CLI
            </button>
          </div>
        </div>

        <template v-if="suggestionForm.provider === 'openai'">
          <label class="field"><span>Base URL</span>
            <input v-model="suggestionForm.baseUrl" placeholder="https://api.openai.com/v1" autocomplete="off" spellcheck="false" />
          </label>
          <div class="field-grid">
            <label class="field"><span>API key</span>
              <input
                v-model="suggestionForm.apiKey"
                type="password"
                autocomplete="off"
                :placeholder="suggestion?.configured && currentProvider === 'openai' ? 'Unchanged (' + suggestion.keyHint + ')' : 'sk-…'"
                :required="!(suggestion?.configured && currentProvider === 'openai')"
              />
            </label>
            <label class="field"><span>Model</span>
              <input v-model="suggestionForm.openaiModel" placeholder="gpt-4o-mini" autocomplete="off" spellcheck="false" />
            </label>
          </div>
          <label class="field"><span>/btw model (optional)</span>
            <input
              v-model="suggestionForm.openaiBtwModel"
              :placeholder="`Same as default (${suggestionForm.openaiModel || 'gpt-4o-mini'})`"
              autocomplete="off"
              spellcheck="false"
            />
          </label>
          <p class="row-sub">
            The key stays on this server; browsers never see it. Suggestions and auto-title send recent messages; /btw also includes concise tool summaries to answer side questions without polluting the main agent's context.
          </p>
        </template>

        <template v-else>
          <div class="pi-status-row">
            <span v-if="piLoading" class="row-sub">Checking for local Pi CLI…</span>
            <span v-else-if="piStatus?.available" class="row-sub">
              Local Pi CLI{{ piStatus.version ? " v" + piStatus.version : "" }} detected on this server. Runs isolated with tools, extensions, sessions, and thinking disabled.
            </span>
            <span v-else class="setting-note is-error">
              {{ piStatus?.error || "Pi CLI (pi) was not found on this server." }}
              Install <code>pi</code> on this server (or set <code>LITEPASEO_PI_PATH</code>), or use an OpenAI-compatible API.
            </span>
            <button type="button" class="btn btn-ghost btn-sm" :disabled="piLoading || suggestionBusy" @click="loadPiStatus">
              {{ piLoading ? "Checking…" : "Refresh" }}
            </button>
          </div>

          <p v-if="piStatus?.available && piStatus.modelsError" class="row-sub">
            {{ piStatus.modelsError }}
          </p>

          <label v-if="piStatus?.available && piStatus.models.length" class="field">
            <span>Model</span>
            <select v-model="piSelectValue" aria-label="Model">
              <option value="">Pi default model</option>
              <optgroup v-for="group in piModelGroups" :key="group.provider" :label="group.provider">
                <option v-for="m in group.models" :key="m" :value="m">{{ m }}</option>
              </optgroup>
              <option :value="CUSTOM_MODEL">Custom model…</option>
            </select>
          </label>

          <label v-if="piStatus?.available && showCustomPiInput" class="field">
            <span>{{ piStatus.models.length ? "Custom model" : "Model (optional)" }}</span>
            <input
              v-model="suggestionForm.piModel"
              placeholder="provider/model (leave blank for Pi default)"
              autocomplete="off"
              spellcheck="false"
            />
          </label>

          <label v-if="piStatus?.available" class="field">
            <span>/btw model (optional)</span>
            <input
              v-model="suggestionForm.piBtwModel"
              :placeholder="suggestionForm.piModel ? `Same as default (${suggestionForm.piModel})` : 'Same as Pi default'"
              autocomplete="off"
              spellcheck="false"
            />
          </label>

          <p v-if="switchingAwayFromOpenAI" class="setting-note is-error">
            Saving Local Pi CLI will remove your saved OpenAI API key.
          </p>

          <p class="row-sub">
            Reuses your logged-in Pi providers without entering an API key. Pick a fast, lightweight model (such as Haiku, Flash, or mini) to keep latency and subscription usage low.
          </p>
        </template>

        <div class="ai-toggles">
          <label class="toggle">
            <input v-model="suggestionForm.autoSuggestions" type="checkbox" />
            <span>Predict next message after completed replies</span>
          </label>
          <label class="toggle">
            <input v-model="suggestionForm.autoTitle" type="checkbox" />
            <span>Enable on-demand AI session renaming (Auto-title)</span>
          </label>
        </div>

        <div class="form-actions">
          <button v-if="suggestion?.configured" type="button" class="btn btn-ghost voice-remove" :disabled="suggestionBusy" @click="removeSuggestion">Remove</button>
          <button type="button" class="btn btn-ghost" :disabled="suggestionBusy" @click="cancelSuggestion">Cancel</button>
          <button class="btn btn-primary" :disabled="!canSave">{{ busyAction === "saving" ? "Saving…" : "Save" }}</button>
        </div>
      </fieldset>
    </form>
  </div>
  <p v-if="suggestionMessage" class="setting-note" role="status">{{ suggestionMessage }}</p>
  <p v-if="suggestionError" class="setting-note is-error" role="alert">{{ suggestionError }}</p>
</template>

<style scoped>
.ai-fieldset {
  border: 0;
  padding: 0;
  margin: 0;
  min-width: 0;
  display: grid;
  gap: 12px;
}
.pi-status-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}
.pi-status-row .setting-note {
  margin: 0;
}
.pi-status-row .btn {
  flex: none;
}
.ai-toggles {
  display: grid;
  gap: 8px;
}
</style>
