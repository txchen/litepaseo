export const MAX_LIVE_FRAMES = 4;

interface FrameSlot {
  id: string;
  isVisible: () => boolean;
  evict: () => void;
  touchedAt: number;
}

const activeFrames = new Map<string, FrameSlot>();

/** Registers an active GenUI iframe and pauses the oldest offscreen frame when over budget. */
export function claimGenUiFrame(id: string, isVisible: () => boolean, evict: () => void) {
  activeFrames.set(id, { id, isVisible, evict, touchedAt: Date.now() });
  if (activeFrames.size <= MAX_LIVE_FRAMES) return;
  const candidates = [...activeFrames.values()]
    .filter((slot) => slot.id !== id && !slot.isVisible())
    .sort((a, b) => a.touchedAt - b.touchedAt);
  while (activeFrames.size > MAX_LIVE_FRAMES && candidates.length) {
    const victim = candidates.shift()!;
    activeFrames.delete(victim.id);
    victim.evict();
  }
}

export function touchGenUiFrame(id: string) {
  const slot = activeFrames.get(id);
  if (slot) slot.touchedAt = Date.now();
}

export function releaseGenUiFrame(id: string) {
  activeFrames.delete(id);
}

export function activeGenUiFrameCount() {
  return activeFrames.size;
}

export function resetGenUiFrameBudget() {
  activeFrames.clear();
}

const THEME_VARS = [
  "--surface-0", "--surface-1", "--surface-2", "--surface-3",
  "--fg", "--fg-muted", "--fg-faint",
  "--border", "--border-strong",
  "--accent", "--accent-hover", "--accent-soft", "--accent-fg",
  "--link", "--warn", "--warn-soft", "--danger", "--danger-soft",
  "--code-bg", "--radius", "--radius-sm",
  "--font", "--mono", "--chat-font-size", "--code-font-size",
] as const;

export interface SandboxThemePayload {
  dark: boolean;
  vars: Record<string, string>;
}

/** Samples the active host CSS custom properties so sandboxed frames match light/dark palettes. */
export function sampleHostTheme(dark: boolean): SandboxThemePayload {
  const vars: Record<string, string> = {};
  if (typeof document !== "undefined" && typeof getComputedStyle === "function") {
    const style = getComputedStyle(document.documentElement);
    for (const name of THEME_VARS) {
      const value = style.getPropertyValue(name).trim();
      if (value) vars[name] = value;
    }
  }
  return { dark, vars };
}
