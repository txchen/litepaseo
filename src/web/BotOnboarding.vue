<script setup lang="ts">
import { computed, ref, shallowRef, watch } from "vue";
import type { BotLaunch, BotState, ProviderOption } from "../shared/wire.ts";
import type { Api } from "./use-api.ts";
import Icon from "./Icon.vue";

const props = defineProps<{ state: BotState; api: Api; busy: boolean }>();
const emit = defineEmits<{ back: []; save: [input: BotLaunch & { hostId: string; botCwd: string; existing: boolean }]; repair: []; disable: [] }>();
const config = props.state.config;
const hostId = ref(config?.hostId ?? "");
const botCwd = ref(config?.botCwd ?? "~/.litepaseo-bot");
const existing = ref(!!config);
const enableGenUi = ref(config?.enableGenUi ?? false);
const providers = shallowRef<ProviderOption[]>([]);
const profiles = shallowRef<(Partial<BotLaunch> & { name: string; provider: string })[]>([]);
const provider = ref(""), model = ref(""), thinking = ref(""), mode = ref("");
const error = ref("");
const host = computed(() => props.state.hosts.find(h => h.id === hostId.value));
const selected = computed(() => providers.value.find(p => p.id === provider.value));
const selectedModel = computed(() => selected.value?.models.find(m => m.id === model.value));
function choose(profile?: Partial<BotLaunch>) {
  provider.value = profile?.provider ?? provider.value;
  const models = selected.value?.models ?? [];
  model.value = profile?.model ?? models.find(m => m.isDefault)?.id ?? models[0]?.id ?? "";
  mode.value = profile?.modeId ?? "";
  thinking.value = profile?.thinkingOptionId ?? "";
}
watch(() => props.state.hosts, hosts => {
  if (!hosts.some(h => h.id === hostId.value)) hostId.value = hosts.find(h => !h.problem)?.id ?? "";
}, { immediate: true });
watch([hostId, () => host.value?.problem], async ([id, problem], _, cleanup) => {
  let stale = false;
  cleanup(() => { stale = true; });
  providers.value = [];
  profiles.value = [];
  error.value = "";
  if (!id || problem) return;
  const base = `/hosts/${encodeURIComponent(id)}`;
  void props.api(base + "/settings").then(data => {
    if (!stale && data.features?.agentProfiles) profiles.value = data.config.agentProfiles ?? [];
  }).catch(() => {});
  try {
    const list: ProviderOption[] = await props.api(base + "/providers");
    if (stale) return;
    providers.value = list.filter(p => p.models.length);
    provider.value = providers.value[0]?.id ?? "";
    if (!provider.value) error.value = "No selectable models on this host.";
    choose(config?.hostId === id ? config : undefined);
  } catch (e) { if (!stale) error.value = (e as Error).message; }
}, { immediate: true });
function save() {
  emit("save", { hostId: hostId.value, botCwd: botCwd.value.trim(), existing: existing.value, provider: provider.value, model: model.value,
    thinkingOptionId: thinking.value || undefined, modeId: mode.value || undefined, enableGenUi: enableGenUi.value });
}
</script>

<template>
  <section class="bot-setup">
    <form @submit.prevent="save">
      <header><button type="button" class="icon-btn" aria-label="Back" @click="emit('back')"><Icon name="back" :size="18" /></button>
        <Icon name="bot" :size="20" /><h2>{{ config?.enabled ? 'Bot settings' : 'Enable Bot' }}</h2></header>
      <p class="row-sub">All Bot threads share a knowledge directory on one Paseo host. Chats and files stay on that host.</p>
      <label class="field"><span>Bot host</span><select v-model="hostId" :disabled="config?.enabled" required>
        <option v-for="h in state.hosts" :key="h.id" :value="h.id" :disabled="!!h.problem">{{ h.label }}{{ h.problem ? ` · ${h.problem}` : '' }}</option>
      </select></label>
      <p v-if="!host || host.problem" class="setting-note is-error">{{ host?.problem ?? 'Connect a Paseo 0.21.6+ host to continue.' }}</p>
      <label class="field"><span>Knowledge directory</span><input v-model="botCwd" :disabled="config?.enabled" required /></label>
      <template v-if="!config?.enabled">
        <label><input v-model="existing" type="checkbox" /> Use an existing directory in place</label>
        <p v-if="existing" class="row-sub">Existing files are preserved. Registered projects may remain visible in official Paseo clients.</p>
      </template>
      <label v-if="profiles.length" class="field"><span>Prefill from agent profile</span>
        <select @change="choose(profiles[Number(($event.target as HTMLSelectElement).value)])"><option value="-1">Custom</option>
          <option v-for="(p, index) in profiles" :key="index" :value="index">{{ p.name }}</option>
        </select>
      </label>
      <label class="field"><span>Provider</span><select v-model="provider" required @change="choose()"><option v-for="p in providers" :key="p.id" :value="p.id">{{ p.label }}</option></select></label>
      <label class="field"><span>Model</span><select v-model="model" required @change="thinking = ''"><option v-for="m in selected?.models" :key="m.id" :value="m.id">{{ m.label }}</option></select></label>
      <label v-if="selectedModel?.thinking.length" class="field"><span>Thinking</span><select v-model="thinking"><option value="">Provider default</option><option v-for="t in selectedModel.thinking" :key="t.id" :value="t.id">{{ t.label }}</option></select></label>
      <label v-if="selected?.modes.length" class="field"><span>Mode</span><select v-model="mode"><option value="">Provider default</option><option v-for="m in selected.modes" :key="m.id" :value="m.id">{{ m.label }}</option></select></label>
      <label><input v-model="enableGenUi" type="checkbox" /> Include interactive UI instructions</label>
      <p v-if="error" role="alert">{{ error }}</p>
      <footer>
        <button class="btn btn-primary" :disabled="busy || !selectedModel || !!host?.problem">{{ config?.enabled ? 'Save defaults' : 'Enable Bot' }}</button>
        <template v-if="config?.enabled">
          <button type="button" class="btn" :disabled="busy" @click="emit('repair')">Repair files</button>
          <button type="button" class="btn btn-ghost" :disabled="busy" @click="emit('disable')">Disable Bot</button>
        </template>
      </footer>
    </form>
  </section>
</template>

<style scoped>
.bot-setup { overflow: auto; padding: 24px; }
form { margin: auto; max-width: 480px; display: grid; gap: 16px; font-size: 14px; }
header, footer { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
select { max-width: 100%; width: 100%; }
</style>
