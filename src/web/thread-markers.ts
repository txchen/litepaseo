import type { WorkspaceLabelColor, WorkspaceLabelDef } from "../shared/wire.ts";
import type { Api } from "./use-api.ts";

export interface MarkerChoice {
  name: string;
  color: WorkspaceLabelColor;
}

/** Single-dimension preset thread markers shared across Project threads and Bot threads. */
export const THREAD_MARKER_PRESETS: readonly MarkerChoice[] = [
  { name: "Pending", color: "amber" },
  { name: "Urgent", color: "red" },
  { name: "Review", color: "violet" },
  { name: "Blocked", color: "orange" },
  { name: "Later", color: "sky" },
];

const presetColorMap = new Map<string, WorkspaceLabelColor>(
  THREAD_MARKER_PRESETS.map((p) => [p.name.toLowerCase(), p.color]),
);

/** Resolves a marker's display color: host definition -> preset color -> default blue. */
export function resolveMarkerColor(name: string, hostColors?: ReadonlyMap<string, string>): WorkspaceLabelColor | string {
  const key = name.toLowerCase();
  return hostColors?.get(key) ?? presetColorMap.get(key) ?? "blue";
}

/** Builds menu choices: built-in presets (reusing host casing/color if already defined) plus any extra host labels. */
export function buildMarkerChoices(hostLabels: readonly WorkspaceLabelDef[] = []): MarkerChoice[] {
  const byLower = new Map<string, WorkspaceLabelDef>();
  for (const def of hostLabels) byLower.set(def.name.toLowerCase(), def);
  const used = new Set<string>();
  const out: MarkerChoice[] = [];
  for (const preset of THREAD_MARKER_PRESETS) {
    const key = preset.name.toLowerCase();
    const existing = byLower.get(key);
    out.push(existing ? { name: existing.name, color: existing.color } : preset);
    used.add(key);
  }
  for (const def of hostLabels) {
    const key = def.name.toLowerCase();
    if (!used.has(key)) {
      out.push({ name: def.name, color: def.color });
      used.add(key);
    }
  }
  return out;
}

/**
 * Applies a single-dimension thread marker via the host workspace label API.
 * Assigns the new marker BEFORE unassigning old ones so a partial failure never loses the
 * previous marker and SSE updates never transiently drop the thread out of a "Marked" filter.
 */
export async function applyThreadMarker(options: {
  api: Api;
  labelsEndpoint: string;
  existingLabels: readonly string[] | undefined;
  marker: MarkerChoice | null;
  colorOf: (name: string) => string;
}): Promise<boolean> {
  const existing = options.existingLabels ?? [];
  const target = options.marker;

  // Early no-op check: already matches the desired single marker (or already empty).
  if (!target && existing.length === 0) return false;
  if (target && existing.length === 1 && existing[0].toLowerCase() === target.name.toLowerCase()) return false;

  if (target && !existing.some((old) => old.toLowerCase() === target.name.toLowerCase())) {
    await options.api(options.labelsEndpoint, "POST", {
      name: target.name,
      color: target.color,
      assigned: true,
    });
  }
  for (const old of existing) {
    if (target && old.toLowerCase() === target.name.toLowerCase()) continue;
    await options.api(options.labelsEndpoint, "POST", {
      name: old,
      color: options.colorOf(old),
      assigned: false,
    });
  }
  return true;
}
