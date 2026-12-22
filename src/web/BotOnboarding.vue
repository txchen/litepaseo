<script setup lang="ts">
import { computed, ref, shallowRef, watch } from "vue";
import { DEFAULT_BOT_AUTO_COMPACT_TOKENS, type BotLaunch, type BotState, type ProviderOption } from "../shared/wire.ts";
import type { Api } from "./use-api.ts";
import Icon from "./Icon.vue";

const props = defineProps<{ state: BotState; api: Api; busy: boolean }>();
const emit = defineEmits<{ back: []; save: [input: BotLaunch & { hostId: string; botCwd: string; existing: boolean }]; repair: []; disable: [] }>();
const config = computed(() => props.state.config);
const hostId = ref(props.state.config?.hostId ?? "");
const botCwd = ref(props.state.config?.botCwd ?? "~/.litepaseo-bot");
const existing = ref(!!props.state.config);
const enableGenUi = ref(props.state.config?.enableGenUi ?? false);
const COMPACT_PRESETS = [120_000, DEFAULT_BOT_AUTO_COMPACT_TOKENS, 240_000] as const;
const autoCompactChoice = ref<string>(
  props.state.config?.autoCompactTokens === null
    ? "off"
    : String(props.state.config?.autoCompactTokens ?? DEFAULT_BOT_AUTO_COMPACT_TOKENS),
);
const customCompactTokens = computed(() => {
  const configured = props.state.config?.autoCompactTokens;
  const n = typeof configured === "number" ? configured : Number(autoCompactChoice.value);
  return Number.isInteger(n) && n > 0 && !(COMPACT_PRESETS as readonly number[]).includes(n) ? n : null;
});
const providers = shallowRef<ProviderOption[]>([]);
const profiles = shallowRef<(Partial<BotLaunch> & { name: string; provider: string })[]>([]);
const provider = ref(""), model = ref(""), thinking = ref(""), mode = ref("");
const loadingProviders = ref(false), refreshingProviders = ref(false);
const error = ref("");
const host = computed(() => props.state.hosts.find(h => h.id === hostId.value));
const selected = computed(() => providers.value.find(p => p.id === provider.value));
const selectedModel = computed(() => selected.value?.models.find(m => m.id === model.value));

function choose(profile?: Partial<BotLaunch>) {
  const nextProvider = profile?.provider && providers.value.some(p => p.id === profile.provider)
    ? profile.provider
    : providers.value.some(p => p.id === provider.value)
      ? provider.value
      : providers.value[0]?.id ?? "";
  provider.value = nextProvider;
  const models = providers.value.find(p => p.id === nextProvider)?.models ?? [];
  const wantedModel = profile?.model ?? (profile ? undefined : model.value);
  model.value = wantedModel && models.some(m => m.id === wantedModel)
    ? wantedModel
    : models.find(m => m.isDefault)?.id ?? models[0]?.id ?? "";
  const chosenModel = models.find(m => m.id === model.value);
  const chosenProvider = providers.value.find(p => p.id === nextProvider);
  const wantedMode = profile?.modeId ?? (profile ? "" : mode.value);
  mode.value = wantedMode && chosenProvider?.modes.some(m => m.id === wantedMode) ? wantedMode : "";
  const wantedThinking = profile?.thinkingOptionId ?? (profile ? "" : thinking.value);
  thinking.value = wantedThinking && chosenModel?.thinking.some(t => t.id === wantedThinking) ? wantedThinking : "";
}

function applyProfile(index: number) {
  if (index >= 0 && profiles.value[index]) choose(profiles.value[index]);
}

let loadSeq = 0;
async function loadProviders(id: string, forceRefresh = false) {
  const seq = ++loadSeq;
  error.value = "";
  if (!id || host.value?.problem) {
    providers.value = [];
    profiles.value = [];
    provider.value = model.value = thinking.value = mode.value = "";
    loadingProviders.value = refreshingProviders.value = false;
    return;
  }
  const base = `/hosts/${encodeURIComponent(id)}`;
  const preserve = forceRefresh && providers.value.length > 0;
  if (!preserve) {
    providers.value = [];
    profiles.value = [];
  }
  loadingProviders.value = true;
  refreshingProviders.value = forceRefresh;
  void props.api(base + "/settings").then(data => {
    if (seq === loadSeq && data.features?.agentProfiles) profiles.value = data.config.agentProfiles ?? [];
  }).catch(() => {});
  try {
    if (forceRefresh) {
      await props.api(base + "/settings/providers/refresh", "POST", {}, 60_000).catch(() => {});
      if (seq !== loadSeq) return;
    }
    let list: ProviderOption[] = await props.api(base + "/providers");
    if (seq !== loadSeq) return;
    let selectable = list.filter(p => p.models.length);
    // A freshly started daemon may still have an empty cached catalog; trigger one refresh before giving up.
    if (!selectable.length && !forceRefresh) {
      refreshingProviders.value = true;
      await props.api(base + "/settings/providers/refresh", "POST", {}, 60_000).catch(() => {});
      if (seq !== loadSeq) return;
      list = await props.api(base + "/providers");
      if (seq !== loadSeq) return;
      selectable = list.filter(p => p.models.length);
    }
    providers.value = selectable;
    if (!selectable.length) {
      provider.value = model.value = thinking.value = mode.value = "";
      error.value = "No selectable models found on this host. Check Host settings → Providers, then click Refresh.";
      return;
    }
    const seed = !preserve && config.value?.hostId === id ? config.value : undefined;
    choose(seed);
  } catch (e) {
    if (seq === loadSeq) error.value = (e as Error).message;
  } finally {
    if (seq === loadSeq) {
      loadingProviders.value = false;
      refreshingProviders.value = false;
    }
  }
}

watch(() => props.state.hosts, hosts => {
  if (!hosts.some(h => h.id === hostId.value)) hostId.value = hosts.find(h => !h.problem)?.id ?? "";
}, { immediate: true });
watch([hostId, () => host.value?.problem], ([id]) => {
  void loadProviders(id, false);
}, { immediate: true });

function save() {
  emit("save", {
    hostId: hostId.value,
    botCwd: botCwd.value.trim(),
    existing: existing.value,
    provider: provider.value,
    model: model.value,
    thinkingOptionId: thinking.value || undefined,
    modeId: mode.value || undefined,
    enableGenUi: enableGenUi.value,
    autoCompactTokens: autoCompactChoice.value === "off" ? null : Number(autoCompactChoice.value),
  });
}
</script>

<template>
  <section class="page bot-setup">
    <header class="page-head">
      <button type="button" class="icon-btn back" aria-label="Back" @click="emit('back')">
        <Icon name="back" :size="18" />
      </button>
      <span class="bot-setup-mark" aria-hidden="true"><Icon name="bot" :size="20" /></span>
      <div>
        <h1>{{ config?.enabled ? "Bot settings" : "Enable Bot" }}</h1>
        <p class="subtle">One cross-host coordinator above all your Paseo projects. Threads and knowledge stay on the Bot host.</p>
      </div>
    </header>

    <form class="page-body bot-setup-body" @submit.prevent="save">
      <h2 class="section-label">Host &amp; knowledge</h2>
      <div class="card">
        <div class="form-card">
          <label class="field">
            <span>Bot host</span>
            <select v-model="hostId" :disabled="config?.enabled" required>
              <option v-for="h in state.hosts" :key="h.id" :value="h.id" :disabled="!!h.problem">
                {{ h.label }}{{ h.problem ? ` · ${h.problem}` : "" }}
              </option>
            </select>
          </label>
          <p v-if="!host || host.problem" class="setting-note is-error" role="alert">
            {{ host?.problem ?? "Connect a Paseo 0.21.6+ host to continue." }}
          </p>
          <label class="field">
            <span>Knowledge directory</span>
            <input v-model="botCwd" :disabled="config?.enabled" placeholder="~/.litepaseo-bot" required />
          </label>
          <p v-if="!config?.enabled && !existing" class="field-help">
            LitePaseo initializes a multi-file Markdown repository here and keeps Bot threads hidden from ordinary project lists.
          </p>
        </div>
        <label v-if="!config?.enabled" class="card-row switch-row">
          <div class="grow">
            <div class="row-title">Use an existing directory in place</div>
            <div class="row-sub">Keep existing notes untouched. Registered projects may remain visible in official Paseo clients.</div>
          </div>
          <input v-model="existing" class="switch" type="checkbox" />
        </label>
      </div>

      <div class="section-head">
        <h2 class="section-label">Default agent</h2>
        <button
          type="button"
          class="btn btn-sm btn-ghost"
          :disabled="loadingProviders || !hostId || !!host?.problem"
          @click="loadProviders(hostId, true)"
        >
          <Icon name="refresh" :size="13" />{{ refreshingProviders ? "Refreshing…" : loadingProviders ? "Loading…" : "Refresh" }}
        </button>
      </div>
      <div class="card">
        <div v-if="loadingProviders || providers.length || error" class="form-card">
          <div v-if="loadingProviders" class="provider-status" role="status" aria-live="polite">
            <span class="spinner"></span>
            <span>{{ refreshingProviders ? "Refreshing provider catalog on host…" : "Loading providers…" }}</span>
          </div>
          <template v-else-if="providers.length">
            <label v-if="profiles.length" class="field">
              <span>Prefill from agent profile</span>
              <select @change="applyProfile(Number(($event.target as HTMLSelectElement).value))">
                <option value="-1">Custom</option>
                <option v-for="(p, index) in profiles" :key="index" :value="index">{{ p.name }}</option>
              </select>
            </label>
            <div class="field-grid">
              <label class="field">
                <span>Provider</span>
                <select v-model="provider" required @change="choose()">
                  <option v-for="p in providers" :key="p.id" :value="p.id">{{ p.label }}</option>
                </select>
              </label>
              <label class="field">
                <span>Model</span>
                <select v-model="model" required @change="thinking = ''">
                  <option v-for="m in selected?.models" :key="m.id" :value="m.id">{{ m.label }}</option>
                </select>
              </label>
            </div>
            <div v-if="selectedModel?.thinking.length || selected?.modes.length" class="field-grid">
              <label v-if="selectedModel?.thinking.length" class="field">
                <span>Thinking</span>
                <select v-model="thinking">
                  <option value="">Provider default</option>
                  <option v-for="t in selectedModel.thinking" :key="t.id" :value="t.id">{{ t.label }}</option>
                </select>
              </label>
              <label v-if="selected?.modes.length" class="field">
                <span>Mode</span>
                <select v-model="mode">
                  <option value="">Provider default</option>
                  <option v-for="m in selected.modes" :key="m.id" :value="m.id">{{ m.label }}</option>
                </select>
              </label>
            </div>
          </template>
          <div v-else-if="error" class="provider-empty" role="alert">
            <p class="setting-note is-error">{{ error }}</p>
            <button type="button" class="btn btn-sm" :disabled="loadingProviders || !hostId || !!host?.problem" @click="loadProviders(hostId, true)">
              Try again
            </button>
          </div>
        </div>
        <label class="card-row switch-row">
          <div class="grow">
            <div class="row-title">Interactive UI in Bot threads</div>
            <div class="row-sub">Include sandboxed <code>```app</code> view instructions in new Bot threads (~170 tokens). Existing threads can always use <code>/ui</code>.</div>
          </div>
          <input v-model="enableGenUi" class="switch" type="checkbox" />
        </label>
        <div class="form-card">
          <label class="field">
            <span>Auto-compact Bot context</span>
            <select v-model="autoCompactChoice">
              <option value="off">Off</option>
              <option value="120000">120K tokens (lean)</option>
              <option value="160000">160K tokens (balanced · default)</option>
              <option value="240000">240K tokens (longer memory)</option>
              <option v-if="customCompactTokens" :value="String(customCompactTokens)">
                {{ Math.round(customCompactTokens / 1000) }}K tokens (custom)
              </option>
            </select>
          </label>
          <p class="field-help">
            Automatically compacts idle Bot threads before long-context cache reads snowball (also capped at 72% of each model's context window).
          </p>
        </div>
      </div>

      <div class="bot-setup-actions">
        <button class="btn btn-primary" :disabled="busy || loadingProviders || !selectedModel || !!host?.problem">
          {{ config?.enabled ? "Save defaults" : "Enable Bot" }}
        </button>
        <p v-if="error && providers.length" class="setting-note is-error" role="alert">{{ error }}</p>
      </div>

      <template v-if="config?.enabled">
        <h2 class="section-label">Maintenance</h2>
        <div class="card">
          <div class="card-row">
            <div class="grow">
              <div class="row-title">Repair knowledge &amp; bridge files</div>
              <div class="row-sub">Restore missing presets, refresh <code>lpbot.mjs</code>, and re-sync <code>projects.md</code> without overwriting your notes.</div>
            </div>
            <button type="button" class="btn btn-outline" :disabled="busy" @click="emit('repair')">Repair files</button>
          </div>
          <div class="card-row">
            <div class="grow">
              <div class="row-title">Disable Bot</div>
              <div class="row-sub">Stop the cross-host bridge and schedules. Threads and knowledge files stay intact on the host.</div>
            </div>
            <button type="button" class="btn btn-ghost is-danger-text" :disabled="busy" @click="emit('disable')">Disable Bot</button>
          </div>
        </div>
      </template>
    </form>
  </section>
</template>

<style scoped>
.bot-setup-mark {
  display: inline-grid;
  place-items: center;
  width: 34px;
  height: 34px;
  border-radius: 10px;
  background: var(--accent-soft);
  color: var(--accent);
  flex: none;
}
.bot-setup .page-head,
.bot-setup-body {
  max-width: 640px;
}
.form-card + .card-row,
.card-row + .form-card {
  border-top: 1px solid var(--border);
}
.section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.section-head .section-label {
  margin-bottom: 0;
}
.section-head .btn {
  margin-top: 16px;
}
.field-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}
.field-grid .field {
  min-width: 0;
}
.field-grid select {
  width: 100%;
  max-width: 100%;
}
.provider-status {
  display: flex;
  align-items: center;
  gap: 10px;
  color: var(--fg-muted);
  font-size: 13px;
  padding: 6px 0;
}
.provider-empty {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.provider-empty .setting-note {
  margin: 0;
  flex: 1 1 240px;
}
.bot-setup-actions {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-top: 18px;
}
.is-danger-text {
  color: var(--danger);
}
@media (max-width: 600px) {
  .field-grid {
    grid-template-columns: 1fr;
  }
}
</style>
