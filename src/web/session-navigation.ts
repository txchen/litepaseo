import { computed, onUnmounted, ref, shallowRef, watch } from "vue";
import type { AgentSummary } from "../shared/wire.ts";
import type { DirectoryStore } from "./directory-store.ts";
import { dialogOpen } from "./use-dialog.ts";

/** Visits, not daemon updates. A cycle freezes the order until Alt is released. */
export function useSessionNavigation(store: DirectoryStore<AgentSummary>, visit: () => string | null, open: (key: string) => void) {
  const keys = shallowRef<string[]>([]);
  const cycle = shallowRef<string[]>([]);
  const position = ref(0);
  const lookup = (ids: string[]) => {
    store.version.value;
    return ids.flatMap(key => store.get(key) ?? []);
  };
  const recent = computed(() => lookup(keys.value));
  const choices = computed(() => lookup(cycle.value));
  const selected = computed(() => cycle.value[position.value]);
  function cancel() { cycle.value = []; }
  function clear() { cancel(); keys.value = []; }
  watch(visit, key => {
    if (key) keys.value = [key, ...keys.value.filter(id => id !== key)].slice(0, 30);
  }, { immediate: true });
  function keydown(event: KeyboardEvent) {
    if (event.key === "Escape" && cycle.value.length) { event.preventDefault(); cancel(); return; }
    if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || !event.altKey || event.code !== "Backquote" || dialogOpen()) return;
    event.preventDefault();
    if (event.repeat) return;
    if (!cycle.value.length) {
      cycle.value = recent.value.slice(0, 10).map(a => a.key);
      position.value = cycle.value.indexOf(visit() ?? "");
    }
    const count = cycle.value.length;
    if (count) position.value = position.value < 0 ? 0 : (position.value + (event.shiftKey ? -1 : 1) + count) % count;
  }
  function keyup(event: KeyboardEvent) {
    if (event.key !== "Alt" || !cycle.value.length) return;
    const key = selected.value;
    cancel();
    if (key && store.get(key) && !dialogOpen()) open(key);
  }
  window.addEventListener("keydown", keydown);
  window.addEventListener("keyup", keyup);
  window.addEventListener("blur", cancel);
  onUnmounted(() => {
    window.removeEventListener("keydown", keydown);
    window.removeEventListener("keyup", keyup);
    window.removeEventListener("blur", cancel);
  });
  return { recent, choices, selected, clear, cancel };
}
