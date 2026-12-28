<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, reactive, ref, useId } from "vue";
import { fetchGenUiImage, MAX_IMAGES } from "./genui-images.ts";
import { parseGenUiTemplate } from "./genui-templates.ts";

const props = defineProps<{ name: string; code: string; base?: string }>();
const emit = defineEmits<{ action: [kind: "draft" | "send", text: string]; inspect: [] }>();
// The card keys this component by revision, including Reset and agent changes.
const spec = parseGenUiTemplate(props.name, props.code);
const group = useId();
const current = ref(0);
const zoomed = reactive(new Set<number>());
const urls = reactive(new Map<string, string>());
function discard(path: string) {
  const url = urls.get(path);
  if (url) URL.revokeObjectURL(url);
  urls.delete(path);
}

const images = spec.name === "gallery" ? spec.items : spec.name === "choices" ? spec.options : [];
if (images.length && props.base) {
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]);
  const paths = new Set(images.map(i => i.path).filter(p => p !== null));
  for (const path of [...paths].slice(0, MAX_IMAGES)) {
    urls.set(path, "");
    fetchGenUiImage(props.base, path, signal).then(blob => {
      if (controller.signal.aborted) return;
      if (blob) urls.set(path, URL.createObjectURL(blob));
      else urls.delete(path);
    });
  }
  onBeforeUnmount(() => {
    controller.abort();
    for (const path of urls.keys()) discard(path);
  });
}

async function toggleZoom(index: number, event: MouseEvent) {
  if (zoomed.delete(index)) return;
  const button = event.currentTarget as HTMLButtonElement;
  const pan = button.parentElement!;
  const rect = button.getBoundingClientRect();
  zoomed.add(index);
  await nextTick();
  // Keep the inspected point under the pointer; center keyboard-initiated zoom.
  pan.scrollTo(event.detail ? event.clientX - rect.left : rect.width / 2,
    event.detail ? event.clientY - rect.top : rect.height / 2);
}

const choices = spec.name === "choices" ? spec : null;
const defaults = choices?.options.flatMap((o, i) => o.selected ? [i] : []) ?? [];
const selected = ref(choices?.multi ? defaults : defaults.slice(0, 1));
function select(index: number, event: Event) {
  if (!choices?.multi) selected.value = [index];
  else if ((event.target as HTMLInputElement).checked) selected.value.push(index);
  else selected.value = selected.value.filter(i => i !== index);
}
function submit(event: Event) {
  if (!event.isTrusted || !choices || !selected.value.length) return;
  const labels = choices.options.filter((_, i) => selected.value.includes(i)).map(o => o.id ? `${o.label} (${o.id})` : o.label);
  emit("action", choices.submitMode, `${choices.prompt || "Selected"}: ${labels.join(", ")}`);
}
function act(event: Event, action: { draft: string; send: string }) {
  if (event.isTrusted) emit("action", action.send ? "send" : "draft", action.send || action.draft);
}

const table = spec.name === "metrics" ? spec.table : null;
const column = ref(-1);
const ascending = ref(true);
function sort(index: number) {
  ascending.value = index !== column.value || !ascending.value;
  column.value = index;
}
const rows = computed(() => {
  if (!table || column.value < 0) return table?.rows;
  const collator = new Intl.Collator(undefined, { numeric: true });
  return [...table.rows].sort((a, b) => {
    const x = a[column.value], y = b[column.value];
    const diff = typeof x === "number" && typeof y === "number" ? x - y : collator.compare(String(x), String(y));
    return ascending.value ? diff : -diff;
  });
});
</script>

<template>
  <div v-if="spec.error" class="genui-diag" role="status">
    <span class="genui-diag-text">{{ spec.error }}</span>
    <button class="extension-action" type="button" @click="emit('inspect')">View code</button>
  </div>
  <div v-else class="genui-template">
    <template v-if="spec.name === 'gallery'">
      <div v-if="spec.mode === 'tabs' && spec.items.length > 1" class="line" role="group" aria-label="Choose image">
        <button v-for="(item, i) in spec.items" :key="i" class="btn btn-outline" type="button"
          :aria-pressed="current === i" @click="current = i">{{ item.label }}</button>
      </div>
      <div class="gallery" :class="spec.mode">
        <figure v-for="(item, i) in spec.items" v-show="spec.mode !== 'tabs' || i === current" :key="i">
          <div v-if="item.path && urls.get(item.path)" class="pan">
            <button type="button" class="zoom" :aria-label="`Zoom 2×: ${item.label}`"
              :aria-pressed="zoomed.has(i)" @click="toggleZoom(i, $event)">
              <img :src="urls.get(item.path)" :alt="item.label" :class="{ pixelated: item.pixelated }" @error="discard(item.path)" />
            </button>
          </div>
          <div v-else class="placeholder">{{ item.path && urls.has(item.path) ? 'Loading…' : 'Image unavailable' }}</div>
          <figcaption>
            <span class="line"><strong v-if="spec.mode !== 'tabs' || spec.items.length === 1">{{ item.label }}</strong>
              <span v-if="item.badge" class="extension-pill">{{ item.badge }}</span></span>
            <span v-if="item.caption" class="subtle">{{ item.caption }}</span>
          </figcaption>
        </figure>
      </div>
    </template>

    <fieldset v-else-if="choices">
      <legend>{{ choices.prompt || (choices.multi ? 'Select one or more' : 'Choose one') }}</legend>
      <div v-if="choices.subtitle" class="subtle">{{ choices.subtitle }}</div>
      <div class="tiles">
        <label v-for="(o, i) in choices.options" :key="i" class="tile option" :for="`${group}-${i}`" :class="{ picked: selected.includes(i) }">
          <input :id="`${group}-${i}`" :type="choices.multi ? 'checkbox' : 'radio'" :name="group" :checked="selected.includes(i)" @change="select(i, $event)" />
          <span class="option-body">
            <img v-if="o.path && urls.get(o.path)" :src="urls.get(o.path)" alt="" @error="discard(o.path)" />
            <span class="line"><strong>{{ o.label }}</strong><span v-if="o.badge" class="extension-pill">{{ o.badge }}</span></span>
            <span v-if="o.summary" class="subtle">{{ o.summary }}</span>
            <span v-if="o.tags.length" class="line"><span v-for="(tag, j) in o.tags" :key="j" class="extension-pill">{{ tag }}</span></span>
            <span v-for="(pro, j) in o.pros" :key="`pro${j}`"><b data-tone="ok">+</b> {{ pro }}</span>
            <span v-for="(con, j) in o.cons" :key="`con${j}`"><b data-tone="danger">−</b> {{ con }}</span>
          </span>
        </label>
      </div>
      <button class="btn btn-primary" type="button" :disabled="!selected.length" @click="submit">
        {{ choices.submitLabel || (choices.submitMode === 'draft' ? 'Add to composer' : 'Confirm selection') }}
      </button>
    </fieldset>

    <template v-else-if="spec.name === 'metrics'">
      <div v-if="spec.kpis.length" class="tiles kpis">
        <div v-for="(k, i) in spec.kpis" :key="i" class="tile">
          <div class="subtle">{{ k.label }}</div>
          <div class="line"><strong class="value" :data-tone="k.tone">{{ k.value }}</strong>
            <b v-if="k.delta !== ''" :data-tone="k.tone">{{ k.delta }}</b></div>
          <div v-if="k.note" class="subtle">{{ k.note }}</div>
        </div>
      </div>
      <div v-for="(bar, i) in spec.bars" :key="i">
        <div class="line"><span>{{ bar.label }}</span><strong class="amount">{{ bar.display || bar.value }}</strong></div>
        <div class="track" aria-hidden="true"><div :data-tone="bar.tone"
          :style="{ width: Math.min(100, Math.max(0, bar.value / (bar.max > 0 ? bar.max : spec.max) * 100)) + '%' }" /></div>
      </div>
      <div v-if="table" class="scroll" role="region" aria-label="Metrics table" tabindex="0">
        <table>
          <thead><tr>
            <th v-for="(col, i) in table.columns" :key="i" scope="col" :aria-sort="column !== i ? undefined : ascending ? 'ascending' : 'descending'">
              <button v-if="table.sortable" type="button" @click="sort(i)">{{ col }} <span aria-hidden="true">{{ column !== i ? '↕' : ascending ? '↑' : '↓' }}</span></button>
              <template v-else>{{ col }}</template>
            </th>
          </tr></thead>
          <tbody><tr v-for="(row, i) in rows" :key="i"><td v-for="(value, j) in row" :key="j">{{ value }}</td></tr></tbody>
        </table>
      </div>
    </template>

    <div v-else-if="spec.name === 'steps'">
      <component v-for="(step, i) in spec.steps" :key="i" :is="step.expandable ? 'details' : 'div'" class="step">
        <component :is="step.expandable ? 'summary' : 'div'" class="step-heading">
          <span class="extension-pill" :data-status="step.status">{{ step.status }}</span>
          <strong>{{ step.title }}</strong>
          <span v-if="step.summary" class="subtle"> · {{ step.summary }}</span>
        </component>
        <div v-if="step.details" class="details">{{ step.details }}</div>
        <div v-for="(reference, j) in step.refs" :key="j" class="reference">{{ reference }}</div>
        <button v-if="step.action" type="button" class="btn btn-outline" :data-tone="step.action.tone"
          @click="act($event, step.action)">{{ step.action.label }}</button>
      </component>
    </div>

    <div v-if="spec.actions?.length" class="line actions">
      <button v-for="(a, i) in spec.actions" :key="i" type="button" class="btn btn-outline" :data-tone="a.tone"
        @click="act($event, a)">{{ a.label }}</button>
    </div>
  </div>
</template>

<style scoped>
.genui-template, .option-body { display: grid; grid-template-columns: minmax(0, 1fr); gap: 10px; }
.genui-template { padding: 12px; overflow-wrap: break-word; font-variant-numeric: tabular-nums; }
.line { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.btn { max-width: 100%; white-space: normal; height: auto; min-height: 36px; padding: 5px 12px; }
.actions { border-top: 1px solid var(--border); padding-top: 10px; }
[data-tone="ok"], [data-status="done"] { color: var(--unread); }
[data-tone="warn"] { color: var(--warn); }
[data-tone="danger"], [data-status="blocked"] { color: var(--danger); }
[data-status="active"], .btn[aria-pressed="true"] { color: var(--accent); background: var(--accent-soft); border-color: var(--accent); }
.gallery, .tiles { display: grid; gap: 10px; grid-template-columns: repeat(auto-fit, minmax(min(100%, 210px), 1fr)); }
.compare { grid-template-columns: repeat(2, minmax(0, 1fr)); }
figure, fieldset { min-width: 0; margin: 0; padding: 0; border: 0; }
.pan, .placeholder { overflow: auto; max-height: min(52vh, 440px); border-radius: var(--radius-sm); background: var(--surface-2); }
.placeholder { padding: 18px 6px; color: var(--fg-muted); text-align: center; }
.zoom, .zoom img { display: block; width: 100%; cursor: zoom-in; }
.zoom:focus-visible { outline-offset: -3px; }
.zoom img { object-fit: contain; max-height: min(52vh, 440px); }
.zoom[aria-pressed="true"] { transform: scale(2); transform-origin: top left; }
.zoom[aria-pressed="true"] img { cursor: zoom-out; }
.pixelated { image-rendering: pixelated; }
figcaption:not(:empty) { margin-top: 6px; }
.tile { border: 1px solid var(--border); border-radius: var(--radius-sm); padding: 10px; background: var(--surface-1); }
legend { font-weight: 600; padding: 0; }
fieldset .tiles { margin-block: 10px; }
.option { display: flex; gap: 9px; align-items: flex-start; cursor: pointer; }
.option.picked { background: var(--accent-soft); border-color: var(--accent); }
.option input { flex: none; margin: 3px 0 0; width: 16px; height: 16px; padding: 0; accent-color: var(--accent); }
.option input:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.option-body { flex: 1; min-width: 0; gap: 5px; }
.option img { width: 100%; max-height: 140px; object-fit: contain; }
.kpis { grid-template-columns: repeat(auto-fit, minmax(min(100%, 130px), 1fr)); }
.value { font-size: 1.4em; }
.amount { margin-inline-start: auto; }
.track { margin-top: 4px; border-radius: 4px; background: var(--surface-2); color: var(--accent); }
.track > div { height: 7px; border-radius: inherit; background: currentColor; }
.scroll { overflow: auto; max-height: 22rem; }
table { width: 100%; border-collapse: collapse; text-align: start; }
th, td { min-width: 6em; padding: 6px 8px; text-align: start; border-bottom: 1px solid var(--border); }
th { position: sticky; top: 0; background: var(--surface-2); }
th button { text-align: inherit; min-height: 30px; width: 100%; }
th[aria-sort], th button:hover { color: var(--accent); }
.step + .step { border-top: 1px solid var(--border); }
.step-heading { padding-block: 10px; }
summary { cursor: pointer; }
summary::marker { color: var(--fg-muted); }
.step-heading .extension-pill { margin-inline: 3px 6px; }
details[open] { padding-bottom: 10px; }
.details { white-space: pre-wrap; }
.reference { overflow-wrap: anywhere; color: var(--fg-muted); font: .9em/1.6 var(--mono); }
details button { margin-top: 8px; }
@media (any-pointer: coarse) { .btn, th button { min-height: 44px; } }
</style>
