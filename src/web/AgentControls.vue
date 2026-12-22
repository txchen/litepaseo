<script setup lang="ts">
import ModelPicker from "./ModelPicker.vue";
import { computed, ref, watch } from "vue";
import type { AgentConfigChange, AgentConfigOptions, AgentSummary, PendingProviderSwitch, ProviderOption } from "../shared/wire.ts";
import Icon from "./Icon.vue";
import ProviderIcon from "./ProviderIcon.vue";

/**
 * The composer's agent switches, as in Paseo: model, thinking level, mode and provider features,
 * plus the context window gauge. Options load once per agent (cached briefly); the current
 * values arrive with the live directory, so nothing polls.
 */
const props = defineProps<{
  agent: AgentSummary;
  /** "/hosts/<host>/agents/<agent>" */
  path: string;
  api: (path: string, method?: string, body?: unknown) => Promise<any>;
  disabled: boolean;
  pendingProviderSwitch?: PendingProviderSwitch | null;
  configRevision?: number;
  contextCompacted?: boolean;
}>();
const emit = defineEmits<{ notice: [text: string]; switch: [draft: PendingProviderSwitch | null] }>();

const CACHE_MS = 5 * 60_000;
const cache = new Map<string, { at: number; provider: string; options: AgentConfigOptions }>();
const options = ref<AgentConfigOptions | null>(null);
const pending = ref<Partial<Record<"model" | "thinking" | "mode" | string, string | boolean>>>({});
const pickerOpen = ref(false);
const generations = new Map<string, number>();
let epoch = 0;
const inFlight = new Set<string>();
const canPick = computed(() => !props.disabled && !!(options.value?.models.length || options.value?.canSwitchProvider));

function cachedOptions() {
  const hit = cache.get(props.agent.key);
  if (hit && hit.provider !== props.agent.provider) {
    cache.delete(props.agent.key);
    return undefined;
  }
  return hit;
}
async function load(force = false) {
  const key = props.agent.key;
  const requestEpoch = epoch;
  const hit = cachedOptions();
  if (!force && hit?.provider === props.agent.provider && Date.now() - hit.at < CACHE_MS) {
    options.value = hit.options;
    return;
  }
  try {
    const result = (await props.api(props.path + "/config")) as AgentConfigOptions;
    if (requestEpoch !== epoch) return;
    cache.set(key, { at: Date.now(), provider: props.agent.provider, options: result });
    if (props.agent.key === key) options.value = result;
  } catch {
    if (props.agent.key === key && requestEpoch === epoch) options.value = cachedOptions()?.options ?? null;
  }
}
watch([() => props.agent.key, () => props.agent.provider, () => props.configRevision], ([key, provider, revision], [oldKey, oldProvider, oldRevision]) => {
  epoch++;
  inFlight.clear();
  pickerOpen.value = false;
  if (key === oldKey && (provider !== oldProvider || revision !== oldRevision)) cache.delete(props.agent.key);
  options.value = cachedOptions()?.options ?? null;
  pending.value = {};
  void load();
}, { immediate: true });

const target = computed(() => props.pendingProviderSwitch);
const displayedOptions = computed(() => target.value?.provider ?? options.value);
const model = computed(() => target.value?.model ?? (pending.value.model as string | undefined) ?? props.agent.model ?? null);
const modelOption = computed(() => displayedOptions.value?.models.find((m) => m.id === model.value) ?? null);
/** "anthropic/claude-opus-5-5" → "claude-opus-5-5" until the provider's label is known. */
const modelLabel = computed(() => modelOption.value?.label ?? (model.value ? model.value.split("/").pop()! : "Model"));
// Pending composer selections only apply to future turns.
const activeModelLabel = computed(() => options.value?.models.find(m => m.id === props.agent.model)?.label);
function pickerContext() {
  if (!canPick.value || !options.value) return;
  return { provider: props.agent.provider, current: model.value, options: options.value, pendingProvider: target.value?.provider,
    hostPath: props.path.split("/agents/")[0]!, select: selectModel };
}
defineExpose({ activeModelLabel, focusModel, cycleThinking, pickerContext,
  thinkingChoices: () => props.disabled ? [] : thinkingOptions.value.map(t => ({ ...t, run: () => {
    if (!props.disabled) void change("thinking", { thinkingOptionId: t.id }, t.id);
  } })) });
const thinking = computed(() => (target.value ? target.value.thinkingOptionId ?? modelOption.value?.defaultThinkingId ?? null : (pending.value.thinking as string | undefined) ?? props.agent.thinking ?? modelOption.value?.defaultThinkingId ?? null));
const thinkingOptions = computed(() => modelOption.value?.thinking ?? []);
const thinkingLabel = computed(() => thinkingOptions.value.find((t) => t.id === thinking.value)?.label ?? thinking.value ?? "");
const mode = computed(() => target.value ? target.value.modeId ?? null : (pending.value.mode as string | undefined) ?? props.agent.modeId ?? null);
const modes = computed(() => displayedOptions.value?.modes ?? []);
const modeLabel = computed(() => modes.value.find((m) => m.id === mode.value)?.label ?? "Mode");
const fullAccess = computed(() => /full|bypass|danger|unrestricted/i.test(`${mode.value} ${modeLabel.value}`));
const isPlan = (f: { id: string; label: string }) => /^(plan|plan[-_ ]?mode)$/i.test(f.id) || /^plan(?: mode)?$/i.test(f.label);
const isFast = (f: { id: string; label: string }) => /fast|speed/i.test(`${f.id} ${f.label}`);
const features = computed(() =>
  (target.value ? [] : options.value?.features ?? []).filter((f) => !isPlan(f)).map((f) => {
    const value = pending.value["feature:" + f.id] ?? f.value;
    return f.type === "toggle"
      ? { ...f, value: value as boolean }
      : { ...f, value: value as string | null, current: f.options.find((o) => o.id === value)?.label ?? "" };
  }),
);

// The directory catches up after a change: drop the optimistic value once it matches.
function settlePending() {
  const next = { ...pending.value };
  if (!inFlight.has("model") && next.model === props.agent.model) delete next.model;
  if (!inFlight.has("thinking") && next.thinking === props.agent.thinking) delete next.thinking;
  if (!inFlight.has("mode") && next.mode === props.agent.modeId) delete next.mode;
  for (const feature of options.value?.features ?? []) {
    const slot = "feature:" + feature.id;
    if (!inFlight.has(slot) && next[slot] === feature.value) delete next[slot];
  }
  pending.value = next;
}
watch(() => [props.agent.model, props.agent.thinking, props.agent.modeId], settlePending);

async function change(slot: string, body: AgentConfigChange, value: string | boolean, currentProvider = false) {
  if (!currentProvider && target.value && !slot.startsWith("feature:")) {
    emit("switch", { ...target.value, ...body });
    return;
  }
  const requestEpoch = epoch;
  const generation = (generations.get(slot) ?? 0) + 1;
  generations.set(slot, generation);
  inFlight.add(slot);
  const isCurrent = () => requestEpoch === epoch && generations.get(slot) === generation;
  // The reader may switch agents while the change is in flight: its result and any rollback
  // belong to this agent, never to the one shown afterwards.
  const key = props.agent.key;
  pending.value = { ...pending.value, [slot]: value };
  try {
    const result = await props.api(props.path + "/config", "POST", { ...body, expectedProvider: props.agent.provider });
    if (slot.startsWith("feature:")) cache.delete(key);
    if (props.agent.key !== key || !isCurrent()) return;
    const notice = result?.notice as { message?: string } | null;
    if (notice?.message) emit("notice", notice.message);
    if (slot.startsWith("feature:")) {
      await load(true);
      if (props.agent.key !== key || !isCurrent()) return;
    }
  } catch (e) {
    if (props.agent.key !== key || !isCurrent()) return;
    const next = { ...pending.value };
    delete next[slot];
    pending.value = next;
    emit("notice", (e as Error).message);
  } finally {
    if (isCurrent()) { inFlight.delete(slot); settlePending(); }
  }
}
const pick = (event: Event) => (event.target as HTMLSelectElement).value;

function focusModel() {
  if (canPick.value) pickerOpen.value = true;
}
function closePicker() { pickerOpen.value = false; }
function selectModel(provider: ProviderOption, id: string) {
  closePicker();
  const staged = target.value;
  if (provider.id === (staged?.provider.id ?? props.agent.provider) && id === model.value) return;
  if (provider.id === props.agent.provider) {
    emit("switch", null);
    void change("model", { model: id }, id, true);
  } else {
    const m = provider.models.find(m => m.id === id);
    const previous = staged?.provider.id === provider.id ? staged : null;
    const modeId = previous?.modeId ?? provider.defaultModeId;
    const thinkingOptionId = m?.thinking.some(t => t.id === previous?.thinkingOptionId)
      ? previous?.thinkingOptionId : m?.defaultThinkingId;
    emit("switch", { provider, model: id, ...(modeId ? { modeId } : {}), ...(thinkingOptionId ? { thinkingOptionId } : {}) });
  }
}
function cycleThinking() {
  const list = thinkingOptions.value;
  if (!list.length || props.disabled) return;
  const idx = list.findIndex((t) => t.id === thinking.value);
  const next = list[(idx + 1) % list.length];
  if (next) void change("thinking", { thinkingOptionId: next.id }, next.id);
}

// Context window gauge.
const context = computed(() => {
  const used = props.agent.contextUsed ?? 0,
    max = props.agent.contextMax ?? 0;
  if (!max || (!used && !props.contextCompacted)) return null;
  const k = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(n % 1_000_000 ? 1 : 0)}M` : `${Math.round(n / 1000)}k`);
  if (props.contextCompacted) {
    const prior = used ? ` (was ${k(used)} of ${k(max)})` : "";
    return {
      ratio: 0,
      label: "Compacted",
      high: false,
      title: `Context compacted · exact usage refreshes on next reply${prior}`,
    };
  }
  const ratio = Math.min(1, used / max);
  return {
    ratio,
    label: `${Math.round(ratio * 100)}%`,
    high: ratio >= 0.8,
    title: `Context window: ${k(used)} of ${k(max)} tokens used`,
  };
});
const RING = 2 * Math.PI * 7;
</script>

<template>
  <div class="agent-controls">
    <button type="button" class="chip" :class="{ 'is-disabled': !canPick }" :disabled="!canPick"
      aria-label="Model" aria-haspopup="dialog" :aria-expanded="pickerOpen"
      :title="(target?.provider.label ?? agent.provider) + ' · Model: ' + modelLabel"
      @click="focusModel" @keydown.down.prevent="focusModel" @keydown.up.prevent="focusModel">
      <ProviderIcon :provider="target?.provider.id ?? agent.provider" />
      <span class="chip-text">{{ modelLabel }}</span><Icon name="chevron" :size="11" class="chip-caret" />
    </button>
    <label v-if="thinkingOptions.length" class="chip" :class="{ 'is-disabled': disabled }" :title="'Thinking: ' + thinkingLabel">
      <Icon name="brain" :size="18" /><span class="chip-text">{{ thinkingLabel }}</span><Icon name="chevron" :size="11" class="chip-caret" />
      <select
        aria-label="Thinking"
        :disabled="disabled"
        :value="thinking ?? ''"
        @change="change('thinking', { thinkingOptionId: pick($event) }, pick($event))"
      >
        <option v-for="t in thinkingOptions" :key="t.id" :value="t.id">{{ t.label }}</option>
      </select>
    </label>
    <label v-if="modes.length" class="chip" :class="{ 'is-disabled': disabled }" :title="'Mode: ' + modeLabel">
      <Icon :name="fullAccess ? 'shield-off' : 'shield'" :size="18" /><span class="chip-text">{{ modeLabel }}</span><Icon name="chevron" :size="11" class="chip-caret" />
      <select aria-label="Mode" :disabled="disabled" :value="mode ?? ''" @change="change('mode', { modeId: pick($event) }, pick($event))">
        <option v-if="!mode" value="" disabled>Mode</option>
        <option v-for="m in modes" :key="m.id" :value="m.id" :title="m.description">{{ m.label }}</option>
      </select>
    </label>
    <template v-for="f in features" :key="f.id">
      <button
        v-if="f.type === 'toggle'"
        type="button"
        class="chip chip-toggle"
        :class="{ chosen: f.value, 'chip-icon-only': isFast(f) }"
        :aria-label="f.label"
        :aria-pressed="f.value"
        :title="f.tooltip ?? f.label"
        :disabled="disabled"
        @click="change('feature:' + f.id, { feature: { id: f.id, value: !f.value } }, !f.value)"
      >
        <Icon :name="isFast(f) ? 'bolt' : 'sliders'" :size="18" /><span v-if="!isFast(f)" class="chip-text">{{ f.label }}</span>
      </button>
      <label v-else class="chip" :class="{ 'is-disabled': disabled, 'chip-icon-only': isFast(f), chosen: isFast(f) && f.value === 'fast' }" :title="[f.label, f.current, f.tooltip].filter(Boolean).join(' · ')">
        <Icon v-if="isFast(f)" name="bolt" :size="18" />
        <span v-if="!isFast(f)" class="chip-text"><span class="chip-key">{{ f.label }}:</span> {{ f.current || "Default" }}</span><Icon v-if="!isFast(f)" name="chevron" :size="11" class="chip-caret" />
        <select
          :aria-label="f.label"
          :disabled="disabled"
          :value="f.value ?? ''"
          @change="change('feature:' + f.id, { feature: { id: f.id, value: pick($event) } }, pick($event))"
        >
          <option v-for="o in f.options" :key="o.id" :value="o.id">{{ o.label }}</option>
        </select>
      </label>
    </template>
    <span v-if="context" class="context-gauge" :class="{ 'is-high': context.high }" :title="context.title" role="img" :aria-label="context.title">
      <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
        <circle cx="9" cy="9" r="7" class="context-track" />
        <circle cx="9" cy="9" r="7" class="context-fill" :stroke-dasharray="`${RING * context.ratio} ${RING}`" transform="rotate(-90 9 9)" />
      </svg>
      <span>{{ context.label }}</span>
    </span>
    <ModelPicker v-if="pickerOpen && options" :provider="agent.provider" :current="model" :options="options" :pending-provider="target?.provider" :profile-config="{ provider: target?.provider.id ?? agent.provider, model, modeId: mode, thinkingOptionId: thinking }" @notice="emit('notice', $event)" :host-path="path.split('/agents/')[0]!" :api="api" @select="selectModel" @close="closePicker" />
  </div>
</template>

<style scoped>
.agent-controls {
  flex: 1;
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  overflow-x: auto;
  scrollbar-width: none;
}
.agent-controls::-webkit-scrollbar {
  display: none;
}
.chip {
  position: relative;
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 7px;
  height: 34px;
  max-width: 220px;
  padding: 0 8px;
  border-radius: 999px;
  font-size: 13px;
  font-weight: 400;
  color: var(--fg-muted);
  cursor: pointer;
  white-space: nowrap;
}
.chip :deep(.icon) {
  flex-shrink: 0;
}
.chip-icon-only {
  width: 34px;
  justify-content: center;
  padding: 0;
}
.chip:focus-within {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}
.chip-text {
  overflow: hidden;
  text-overflow: ellipsis;
}
.chip-key {
  font-weight: 400;
}
.chip-caret {
  flex: none;
  transform: rotate(90deg);
  opacity: 0.7;
}
@media (hover: hover) {
  .chip:hover:not(.is-disabled) {
    background: var(--hover);
    color: var(--fg);
  }
}
.chip.is-disabled {
  cursor: default;
  opacity: 0.6;
}
.chip.chosen {
  color: var(--accent);
  background: var(--accent-soft);
}
/* The real <select> covers the chip: native pickers on phones, keyboard support everywhere. */
.chip select {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  opacity: 0;
  cursor: inherit;
  font-size: 16px;
}
.context-gauge {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 7px;
  height: 34px;
  padding: 0 8px;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  color: var(--fg-muted);
}
.context-track {
  fill: none;
  stroke: var(--surface-3);
  stroke-width: 2.5;
}
.context-fill {
  fill: none;
  stroke: var(--fg-muted);
  stroke-width: 2.5;
  stroke-linecap: round;
}
.context-gauge.is-high {
  color: var(--warn);
}
.context-gauge.is-high .context-fill {
  stroke: var(--warn);
}
</style>
