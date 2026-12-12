<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from "vue";
import type { AgentConfigOptions, ProviderOption } from "../shared/wire.ts";
import ProviderIcon from "./ProviderIcon.vue";
import Icon from "./Icon.vue";
import { safeGetItem, safeSetItem } from "./safe-storage.ts";
import { useDialog } from "./use-dialog.ts";
import { modelSelection, searchModels } from "./model-selection.ts";
const props = defineProps<{
  provider: string; current: string | null; hostPath: string;
  options?: AgentConfigOptions;
  catalog?: ProviderOption[];
  pendingProvider?: ProviderOption;
  embedded?: boolean;
  api: (path: string, method?: string, body?: unknown) => Promise<any>;
  profileConfig?: { provider: string; model: string | null; modeId: string | null; thinkingOptionId: string | null };
}>();
const emit = defineEmits<{ select: [provider: ProviderOption, model: string]; close: []; notice: [text: string] }>();
const profileEditing = ref(false), profileName = ref(""), profileError = ref(""), profileBusy = ref(false);
async function saveProfile() {
  if (!props.profileConfig?.model || profileBusy.value) return;
  profileBusy.value = true; profileError.value = "";
  try {
    const { provider, model, modeId, thinkingOptionId } = props.profileConfig;
    const { profile } = await props.api(props.hostPath + "/profiles", "POST", { name: profileName.value, provider, model, ...(modeId ? { modeId } : {}), ...(thinkingOptionId ? { thinkingOptionId } : {}) });
    profileEditing.value = false; profileName.value = "";
    emit("notice", `Saved profile “${profile.name}”`);
  } catch (error) { profileError.value = (error as Error).message; }
  finally { profileBusy.value = false; }
}
const search = ref("");
const dialog = ref<HTMLElement | null>(null);
const input = ref<HTMLInputElement | null>(null);
const providers = ref<ProviderOption[]>([]);
const recentKey = "litepaseo-recent-models:" + props.hostPath;
function readRecent(): string[] {
  try {
    const saved = JSON.parse(safeGetItem(recentKey) ?? "[]");
    return Array.isArray(saved) ? saved.filter(v => typeof v === "string").slice(0, 6) : [];
  } catch { return []; }
}
const recent = readRecent();
const modelKey = (p: string, m: string) => JSON.stringify([p, m]);
function select(provider: ProviderOption, id: string) {
  const key = modelKey(provider.id, id);
  safeSetItem(recentKey, JSON.stringify([key, ...recent.filter(v => v !== key)].slice(0, 6)));
  emit("select", provider, id);
}
const selectedProvider = computed(() => props.pendingProvider?.id ?? props.provider);
const filter = ref(selectedProvider.value);
const searchTerm = computed(() => search.value.trim());
const error = ref("");
const loading = ref(!!props.options?.canSwitchProvider);
const names: Record<string, string> = { claude: "Claude Code", codex: "Codex", pi: "Pi", cursor: "Cursor", gemini: "Gemini" };
const label = (p: ProviderOption) => p.label && p.label !== p.id ? p.label : names[p.id] ?? p.id;
const all = computed<ProviderOption[]>(() => {
  if (props.catalog) return props.catalog.filter(p => p.status !== "error");
  if (!props.options) return [];
  const current = providers.value.find(p => p.id === props.provider);
  // The agent config, not the host-wide catalogue, owns this session's selectable models.
  const local: ProviderOption = {
    ...props.options, id: props.provider, label: current?.label || props.provider, status: "ready",
    defaultModeId: null, models: props.options.models.map(m => ({ ...m, isDefault: false })),
  };
  const others = providers.value.filter(p => p.id !== props.provider && p.status !== "error");
  if (props.pendingProvider && !others.some(p => p.id === props.pendingProvider?.id)) others.push(props.pendingProvider);
  return [local, ...others];
});
const active = computed(() => all.value.find(p => p.id === filter.value) ?? all.value[0]);
const groups = computed(() => modelSelection(active.value?.models ?? [], active.value?.shownModels));
const more = ref(false), legacy = ref(false);
watch(filter, id => {
  const current = id === selectedProvider.value ? props.current : null;
  more.value = groups.value.more.some(m => m.id === current);
  legacy.value = groups.value.legacy.some(m => m.id === current);
}, { immediate: true });
const recentRows = computed(() => recent.flatMap(key => {
  for (const provider of all.value) {
    const model = provider.models.find(m => modelKey(provider.id, m.id) === key);
    if (model) return [{ provider, model }];
  }
  return [];
}));
const rows = computed(() => {
  if (searchTerm.value) return searchModels(all.value.map(p => ({ ...p, label: label(p) })), searchTerm.value);
  if (!filter.value) return recentRows.value;
  const provider = active.value;
  if (!provider) return [];
  return [...groups.value.preferred, ...(more.value ? groups.value.more : []), ...(legacy.value ? groups.value.legacy : [])]
    .map(model => ({ provider, model }));
});
const isCurrent = (provider: string, id: string) => provider === selectedProvider.value && id === props.current;
const index = ref(0);
const highlightedProvider = computed(() => rows.value[index.value]?.provider);
function reveal() {
  void nextTick(() => dialog.value?.querySelector(`#model-result-${index.value}`)?.scrollIntoView({ block: "nearest" }));
}
watch([searchTerm, filter, more, legacy], () => {
  index.value = searchTerm.value ? 0 : Math.max(0, rows.value.findIndex(r => isCurrent(r.provider.id, r.model.id)));
  reveal();
}, { immediate: true });
function chooseProvider(id: string) {
  filter.value = id;
  search.value = "";
  input.value?.focus();
}
function key(event: KeyboardEvent) {
  if (event.isComposing || event.target !== input.value) return;
  if (props.embedded && event.key === "Backspace" && !search.value) {
    event.preventDefault(); emit("close"); return;
  }
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    index.value = (index.value + (event.key === "ArrowDown" ? 1 : -1) + rows.value.length) % (rows.value.length || 1);
    reveal();
  }
  if (event.key === "Enter") {
    event.preventDefault();
    const row = rows.value[index.value];
    if (row) select(row.provider, row.model.id);
  }
}
useDialog(dialog, () => emit("close"), { initialFocus: () => input.value });
onMounted(async () => {
  if (!props.options?.canSwitchProvider) return;
  try { providers.value = await loadProviders(props.hostPath, props.api); }
  catch { error.value = "Could not load other providers. Close and try again."; }
  finally { loading.value = false; }
});
</script>
<script lang="ts">
const providerCache = new Map<string, { at: number; providers: ProviderOption[] }>();
async function loadProviders(path: string, api: (path: string) => Promise<any>): Promise<ProviderOption[]> {
  const hit = providerCache.get(path);
  if (hit && Date.now() - hit.at < 60_000) return hit.providers;
  const providers = await api(path + "/providers") as ProviderOption[];
  providerCache.set(path, { at: Date.now(), providers });
  return providers;
}
</script>
<template>
  <Teleport to="body" :disabled="embedded">
    <div :class="embedded ? 'inline-picker' : 'model-picker-backdrop'" @click.self="emit('close')" @keydown="key">
      <section ref="dialog" class="model-picker" :role="embedded ? 'group' : 'dialog'" aria-label="Choose model" :aria-modal="embedded ? undefined : true">
        <div class="search-row">
          <button v-if="embedded" type="button" aria-label="Back to actions" @click="emit('close')"><Icon name="back" :size="16" /></button>
          <Icon v-else name="search" :size="17" />
          <input ref="input" v-model="search" aria-label="Search models" placeholder="Search models and providers"
            role="combobox" aria-autocomplete="list" aria-controls="model-results" :aria-expanded="true"
            :aria-activedescendant="rows.length ? `model-result-${index}` : undefined" />
          <button type="button" aria-label="Close model picker" @click="emit('close')"><Icon name="close" :size="16" /></button>
        </div>
        <div v-if="all.length > 1 || loading || recentRows.length" class="provider-filters">
          <button v-if="recentRows.length" type="button" :aria-pressed="!searchTerm && !filter" @click="chooseProvider('')"><Icon name="clock" :size="15" />Recent</button>
          <button v-for="p in all" :key="p.id" type="button" :aria-pressed="!searchTerm && filter === p.id"
            @click="chooseProvider(p.id)"><ProviderIcon :provider="p.id" />{{ label(p) }}</button>
          <small v-if="loading" role="status">Loading providers…</small>
        </div>
        <p v-if="error" role="status">{{ error }}</p>
        <div id="model-results" role="listbox" aria-label="Models" class="model-results">
          <button v-for="(row, i) in rows" :id="`model-result-${i}`" :key="row.provider.id + ':' + row.model.id"
            type="button" role="option" :aria-selected="isCurrent(row.provider.id, row.model.id)" :class="{ highlighted: i === index }"
            @click="select(row.provider, row.model.id)">
            <span>{{ row.model.label }}</span>
            <small>{{ label(row.provider) }}{{ row.model.legacy ? ' · Legacy' : '' }}</small>
            <Icon v-if="isCurrent(row.provider.id, row.model.id)" name="check" :size="16" />
          </button>
        </div>
        <p v-if="!rows.length && !loading && (searchTerm || !active?.models.length)">No matching models</p>
        <template v-if="!searchTerm && filter">
          <button v-if="groups.more.length" type="button" :aria-expanded="more" @click="more = !more">More models</button>
          <button v-if="groups.legacy.length" type="button" :aria-expanded="legacy" @click="legacy = !legacy">Legacy models</button>
        </template>
        <p v-if="options && highlightedProvider && highlightedProvider.id !== provider" class="switch-note">
          Switch to {{ label(highlightedProvider) }} on your next message
        </p>
        <footer v-if="options?.canManageProfiles && profileConfig?.provider && profileConfig.model" class="profile-footer">
          <button v-if="!profileEditing" type="button" @click="profileEditing = true; profileError = ''">Save as profile…</button>
          <form v-else @submit.prevent="saveProfile">
            <input @keydown.esc.stop v-model="profileName" aria-label="Profile name" placeholder="Profile name" maxlength="100" required :disabled="profileBusy" />
            <button type="submit" :disabled="profileBusy || !profileName.trim()">Save</button>
            <button type="button" :disabled="profileBusy" @click="profileEditing = false">Cancel</button>
            <p v-if="profileError" role="alert">{{ profileError }}</p>
          </form>
        </footer>
      </section>
    </div>
  </Teleport>
</template>
<style scoped>
.profile-footer { margin-top: 12px; border-top: 1px solid var(--border); padding-top: 8px; }
.profile-footer form { display: flex; flex-wrap: wrap; gap: 4px; }
.profile-footer p { width: 100%; color: var(--danger); }
.model-picker-backdrop { position: fixed; inset: 0; z-index: 1000; background: #0005; display: flex; align-items: center; justify-content: center; padding: 16px; }
.model-picker { width: 480px; max-width: 100%; max-height: 85dvh; overflow: auto; background: var(--surface-0); color: var(--fg); border: 1px solid var(--border); border-radius: 16px; padding: 12px; box-shadow: 0 12px 48px #0004; }
.inline-picker { overflow: auto; }
.inline-picker .model-picker { width: 100%; box-shadow: none; border: 0; }
.search-row, button, .provider-filters { display: flex; align-items: center; gap: 8px; }
.search-row { padding-left: 8px; border-bottom: 1px solid var(--border); margin-bottom: 8px; }
input { flex: 1; min-width: 0; padding: 10px 4px; font-size: 16px; }
button { padding: 9px 10px; cursor: pointer; border-radius: 8px; font-size: 13px; }
.provider-filters { flex-wrap: wrap; gap: 4px; }
.model-results { max-height: 44dvh; overflow: auto; overscroll-behavior: contain; margin: 8px 0; }
.model-results button { width: 100%; text-align: left; min-height: 42px; }
.model-results span { flex: 1; overflow-wrap: anywhere; }
.highlighted, button:hover { background: var(--surface-2); }
[aria-selected="true"] { color: var(--accent); font-weight: 600; }
[aria-pressed="true"] { background: var(--accent-soft); color: var(--accent); }
small, .switch-note { color: var(--fg-muted); font-size: 12px; }
.switch-note { margin: 8px 10px; }
</style>
