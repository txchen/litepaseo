import { computed, onScopeDispose, ref, shallowRef, watch } from "vue";
import type { AgentSummary, HostState } from "../shared/wire.ts";
import { agentPath, type Api } from "./use-api.ts";

type Hit = { agent: AgentSummary; seq: number; epoch: string; role: string };
/** The daemon has no cross-session search. Only probe on explicit submit, three at a time. */
export function useMessageSearch(query: () => string, agents: () => AgentSummary[], hosts: () => HostState[], api: Api) {
  let generation = 0;
  // Changing the query invalidates results but does not stop in-flight RPCs.
  let draining: Promise<unknown> | undefined;
  let targets: AgentSummary[] = [];
  const matches = shallowRef<Hit[]>([]), scanned = ref(0), failures = ref(0), busy = ref(false), more = ref(true);
  watch(query, () => {
    generation++;
    targets = []; matches.value = []; scanned.value = failures.value = 0; busy.value = false; more.value = true;
  }, { flush: "sync" });
  onScopeDispose(() => generation++);
  const status = computed(() => {
    if (!busy.value && !scanned.value && more.value) return "Search active sessions on connected hosts. No background indexing.";
    const progress = `${scanned.value} / ${targets.length} sessions · ${matches.value.length} matches`;
    return progress + (failures.value ? ` · ${failures.value} failed` : "") + (busy.value ? " · Searching…" : "");
  });
  async function search() {
    const term = query();
    if (!term || busy.value || !more.value) return;
    const token = ++generation;
    if (!scanned.value) {
      const online = new Set(hosts().map(h => h.id));
      targets = agents().filter(a => online.has(a.hostId));
    }
    busy.value = true;
    if (draining) await draining;
    if (token !== generation) return;
    const end = Math.min(scanned.value + 12, targets.length);
    while (scanned.value < end) {
      const batch = targets.slice(scanned.value, Math.min(end, scanned.value + 3));
      const pending = Promise.allSettled(batch.map(async agent => {
        const data = await api(`${agentPath(agent)}/search?q=${encodeURIComponent(term)}`);
        const first = data.locations[0];
        return first ? { agent, epoch: data.epoch, seq: first.seq, role: first.role } : null;
      }));
      draining = pending;
      const replies = await pending;
      draining = undefined;
      if (token !== generation) return;
      for (const reply of replies) {
        if (reply.status === "rejected") failures.value++;
        else if (reply.value) matches.value = [...matches.value, reply.value];
      }
      scanned.value += batch.length;
    }
    more.value = end < targets.length;
    busy.value = false;
  }
  return { matches, scanned, busy, more, search, status };
}
