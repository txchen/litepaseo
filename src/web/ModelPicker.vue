<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from "vue";
import type { AgentConfigOptions, ProviderOption } from "../shared/wire.ts";
import { modelSelection, searchModels } from "./model-selection.ts";
const props = defineProps<{
  provider: string; current: string | null; options: AgentConfigOptions; hostPath: string;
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
const profileInput = ref<HTMLInputElement | null>(null);
const providers = ref<ProviderOption[]>([]);
const filter = ref(props.provider), more = ref(false), legacy = ref(false), index = ref(0), error = ref("");
const currentProvider = computed<ProviderOption>(() => ({ id: props.provider, label: props.provider, status: "ready", defaultModeId: null,
  ...props.options, models: props.options.models.map(m => ({ ...m, isDefault: false })) }));
const all = computed(() => [currentProvider.value, ...providers.value.filter(p => p.id !== props.provider)]);
const groups = computed(() => {
  const p = all.value.find(p => p.id === filter.value) ?? currentProvider.value;
  return { provider: p, ...modelSelection(p.models, p.shownModels, props.current) };
});
const rows = computed(() => search.value.trim() ? searchModels(all.value, search.value) :
  [...groups.value.preferred, ...(more.value ? groups.value.more : []), ...(legacy.value ? groups.value.legacy : [])].map(model => ({ provider: groups.value.provider, model })));
watch([search, filter, more, legacy], () => { index.value = 0; });
function key(event: KeyboardEvent) {
  if (event.key === "Tab") {
    const items = dialog.value?.querySelectorAll<HTMLElement>('input:not(:disabled), button:not(:disabled)');
    const first = items?.[0], last = items?.[items.length - 1];
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
  }
  if (event.isComposing || event.target === profileInput.value) return;
  if (event.key === "Escape") { event.preventDefault(); emit("close"); }
  if (event.target !== input.value) return;
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault(); index.value = (index.value + (event.key === "ArrowDown" ? 1 : -1) + rows.value.length) % (rows.value.length || 1);
    void nextTick(() => document.getElementById(`model-result-${index.value}`)?.scrollIntoView({ block: "nearest" }));
  }
  if (event.key === "Enter") { event.preventDefault(); const row = rows.value[index.value]; if (row) emit("select", row.provider, row.model.id); }
}
onMounted(async () => {
  input.value?.focus();
  if (!props.options.canSwitchProvider) return;
  try { providers.value = await loadProviders(props.hostPath, props.api); }
  catch { error.value = "Could not load other providers. Close and try again."; }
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
  <Teleport to="body">
    <div class="model-picker-backdrop" @click.self="emit('close')" @keydown="key">
      <section ref="dialog" class="model-picker" role="dialog" aria-label="Choose model" aria-modal="true">
        <div class="search-row"><input ref="input" v-model="search" aria-label="Search models" placeholder="Search models and providers" role="combobox" aria-autocomplete="list" aria-controls="model-results" :aria-expanded="true" :aria-activedescendant="rows.length ? `model-result-${index}` : undefined" /><button type="button" aria-label="Close model picker" @click="emit('close')">×</button></div>
        <div v-if="all.length > 1" class="provider-filters"><button v-for="p in all" :key="p.id" type="button" :aria-pressed="filter === p.id" @click="filter = p.id; search = ''">{{ p.label }}</button></div>
        <p v-if="error" role="status">{{ error }}</p>
        <div id="model-results" role="listbox" aria-label="Models" class="model-results">
          <button v-for="(row, i) in rows" :id="`model-result-${i}`" :key="row.provider.id + ':' + row.model.id" type="button" role="option" :aria-selected="i === index" @click="emit('select', row.provider, row.model.id)">{{ row.model.label }} <small>{{ row.provider.label }}{{ row.model.legacy ? ' · Legacy' : '' }}</small></button>
        </div>
        <p v-if="!rows.length">No matching models</p>
        <template v-if="!search.trim()"><button v-if="groups.more.length" type="button" :aria-expanded="more" @click="more = !more">More models</button><button v-if="groups.legacy.length" type="button" :aria-expanded="legacy" @click="legacy = !legacy">Legacy models</button></template>
        <footer v-if="options.canManageProfiles && profileConfig?.provider && profileConfig.model" class="profile-footer">
          <button v-if="!profileEditing" type="button" @click="profileEditing = true; profileError = ''">Save as profile…</button>
          <form v-else @submit.prevent="saveProfile">
            <input ref="profileInput" v-model="profileName" aria-label="Profile name" placeholder="Profile name" maxlength="100" required :disabled="profileBusy" />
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
.model-picker { width: 440px; max-width: 100%; max-height: 80dvh; overflow: auto; background: var(--surface-0); color: var(--fg); border: 1px solid var(--border); border-radius: 16px; padding: 16px; box-shadow: 0 12px 48px #0004; }
.search-row { display: flex; gap: 8px; } input { flex: 1; min-width: 0; padding: 10px; } button { padding: 8px 12px; cursor: pointer; border-radius: 8px; } .provider-filters { display: flex; flex-wrap: wrap; gap: 4px; margin: 8px 0; }
.model-results { max-height: 45dvh; overflow: auto; margin: 8px 0; } .model-results button { display: flex; justify-content: space-between; gap: 12px; width: 100%; text-align: left; } [aria-selected="true"], [aria-pressed="true"] { background: var(--accent-soft); color: var(--accent); } small { color: var(--fg-muted); }
</style>
