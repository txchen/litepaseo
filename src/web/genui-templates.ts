import { genUiImagePath } from "./genui-images.ts";

type Fields = Record<string, unknown>;

function object(value: unknown): Fields {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error();
  return value as Fields;
}

function list(value: unknown, limit = 100): unknown[] {
  if (!Array.isArray(value) || value.length > limit) throw new Error();
  return value;
}

function entries(value: unknown) {
  const items = list(value);
  if (!items.length) throw new Error();
  return items.map(object);
}

function text(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function required(value: unknown) {
  const s = text(value);
  if (!s) throw new Error();
  return s;
}

function strings(value: unknown) {
  if (typeof value === "string") {
    const s = text(value);
    return s ? [s] : [];
  }
  return list(value ?? []).map(required);
}

function number(value: unknown) {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error();
  return value;
}

function cell(value: unknown) {
  return typeof value === "string" ? value : number(value);
}

function action(value: unknown) {
  const a = object(value);
  const draft = text(a.draft);
  const send = text(a.send);
  if (!!draft === !!send) throw new Error();
  return { label: required(a.label), draft, send, tone: text(a.tone) };
}

function table(value: unknown) {
  const t = object(value);
  const columns = list(t.columns, 32).map(required);
  if (!columns.length) throw new Error();
  const rows = list(t.rows, 500).map(row => {
    const cells = list(row, columns.length);
    if (cells.length !== columns.length) throw new Error();
    return cells.map(cell);
  });
  return { columns, rows, sortable: t.sortable === true };
}

/** Bound list sizes and input length before building DOM. Never bind arbitrary JSON objects in Vue. */
export function parseGenUiTemplate(name: string, code: string) {
  if (!["gallery", "choices", "metrics", "steps"].includes(name)) return { error: "Unknown interactive template." };
  if (code.length > 128_000) return { error: "Template is too large." };
  try {
    const spec = object(JSON.parse(code));
    const actions = list(spec.actions ?? [], 16).map(action);
    if (name === "gallery") {
      const items = entries(spec.items).map((i, index) => ({
        label: text(i.label) || `Image ${index + 1}`, path: genUiImagePath(required(i.src)),
        caption: text(i.caption), badge: text(i.badge), pixelated: i.pixelated === true,
      }));
      const mode = text(spec.mode) || "tabs";
      if (!["tabs", "grid", "compare"].includes(mode) || (mode === "compare" && items.length !== 2)) throw new Error();
      return { name, actions, items, mode } as const;
    }
    if (name === "choices") {
      const options = entries(spec.options).map(o => ({
        id: text(o.id), label: required(o.label), summary: text(o.summary), badge: text(o.badge),
        tags: strings(o.tags), pros: strings(o.pros), cons: strings(o.cons),
        path: genUiImagePath(text(o.src)), selected: o.selected === true,
      }));
      const multi = spec.mode === "multi";
      if (spec.mode != null && !multi && spec.mode !== "single") throw new Error();
      return { name, actions, options, multi, prompt: text(spec.prompt), subtitle: text(spec.subtitle),
        submitLabel: text(spec.submitLabel), submitMode: spec.submitMode === "send" ? "send" : "draft" } as const;
    }
    if (name === "metrics") {
      const kpis = list(spec.kpis ?? []).map(object).map(k => ({
        label: required(k.label), value: cell(k.value), delta: k.delta == null ? "" : cell(k.delta),
        tone: text(k.tone), note: text(k.note),
      }));
      const bars = list(spec.bars ?? []).map(object).map(b => ({
        label: required(b.label), value: number(b.value), max: b.max == null ? 0 : number(b.max),
        display: text(b.display), tone: text(b.tone),
      }));
      const max = Math.max(0, ...bars.map(b => b.value)) || 1;
      if (!kpis.length && !bars.length && !spec.table) throw new Error();
      return { name, actions, kpis, bars, max, table: spec.table ? table(spec.table) : null } as const;
    }
    const steps = entries(spec.steps).map(s => {
      const status = text(s.status) || "pending";
      if (!["done", "active", "pending", "blocked"].includes(status)) throw new Error();
      const details = text(s.details);
      const refs = strings(s.refs);
      const stepAction = s.action ? action(s.action) : null;
      return { title: required(s.title), status, summary: text(s.summary),
        details, refs, action: stepAction, expandable: !!(details || refs.length || stepAction) };
    });
    return { name: "steps", actions, steps } as const;
  } catch (err) {
    return { error: err instanceof SyntaxError ? "Invalid template JSON." : `Invalid ${name} specification.` };
  }
}
