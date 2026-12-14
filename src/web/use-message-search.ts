import { computed, onScopeDispose, ref, shallowRef, watch } from "vue";
import type { AgentSummary, ArchivedWorkspaceSummary, HostState } from "../shared/wire.ts";
import { agentPath, type Api } from "./use-api.ts";

export type MessageSearchScope = "active" | "archived";

export type MessageHit =
  | { kind: "active"; agent: AgentSummary; seq: number; epoch: string; role: string }
  | { kind: "archived"; archived: ArchivedWorkspaceSummary; seq: number; epoch: string; role: string };

type Target =
  | { kind: "active"; agent: AgentSummary }
  | { kind: "archived"; archived: ArchivedWorkspaceSummary };

/**
 * The daemon has no cross-session search. Only scan after explicit user confirmation, three
 * sessions at a time, with cancellation at any point. Active and archived sessions are searched
 * separately so an active search never pays for archived history.
 */
export function useMessageSearch(
  query: () => string,
  scope: () => MessageSearchScope,
  agents: () => AgentSummary[],
  hosts: () => HostState[],
  api: Api,
) {
  let generation = 0;
  // Changing the query or cancelling invalidates results and stops new probes, but does not abort in-flight RPCs.
  let draining: Promise<unknown> | undefined;
  let targets: Target[] = [];
  let targetsLoaded = false;

  const matches = shallowRef<MessageHit[]>([]);
  const scanned = ref(0);
  const total = ref(0);
  const failures = ref(0);
  const busy = ref(false);
  const loadingTargets = ref(false);
  const cancelled = ref(false);
  const more = ref(true);

  const activeCount = computed(() => {
    const online = new Set(hosts().map(h => h.id));
    return agents().filter(a => online.has(a.hostId)).length;
  });
  const archivedHostsCount = computed(() => hosts().filter(h => h.archivedAgentsFilter).length);

  function reset() {
    generation++;
    targets = [];
    targetsLoaded = false;
    matches.value = [];
    scanned.value = total.value = failures.value = 0;
    busy.value = loadingTargets.value = cancelled.value = false;
    more.value = true;
  }

  watch([query, scope], reset, { flush: "sync" });
  onScopeDispose(() => generation++);

  const status = computed(() => {
    if (loadingTargets.value) return "Loading archived sessions from connected hosts…";
    if (!busy.value && !scanned.value && !cancelled.value && more.value) {
      if (scope() === "archived") {
        return archivedHostsCount.value
          ? "Search archived sessions on connected hosts (up to 100 per host). Confirm to start."
          : "No connected host supports archived session search.";
      }
      return activeCount.value
        ? `Search ${activeCount.value} active session${activeCount.value === 1 ? "" : "s"} on connected hosts. Confirm to start.`
        : "No active sessions on connected hosts.";
    }
    const progress = `${scanned.value} / ${total.value} sessions · ${matches.value.length} ${matches.value.length === 1 ? "match" : "matches"}`;
    return (
      progress +
      (failures.value ? ` · ${failures.value} failed` : "") +
      (busy.value ? " · Searching…" : cancelled.value && more.value ? " · Cancelled" : "")
    );
  });

  function cancel() {
    if (!busy.value) return;
    generation++;
    busy.value = false;
    loadingTargets.value = false;
    cancelled.value = true;
  }

  async function search() {
    const term = query();
    if (!term || busy.value || !more.value) return;
    const currentScope = scope();
    if (currentScope === "archived" && !archivedHostsCount.value) return;
    const token = ++generation;
    busy.value = true;
    cancelled.value = false;
    if (draining) await draining;
    if (token !== generation) return;

    if (!targetsLoaded) {
      if (currentScope === "active") {
        const online = new Set(hosts().map(h => h.id));
        targets = agents()
          .filter(a => online.has(a.hostId))
          .map(agent => ({ kind: "active" as const, agent }));
        total.value = targets.length;
        targetsLoaded = true;
      } else {
        loadingTargets.value = true;
        const archHosts = hosts().filter(h => h.archivedAgentsFilter);
        const pending = Promise.allSettled(
          archHosts.map(h => api(`/hosts/${encodeURIComponent(h.id)}/archived-agents`)),
        );
        draining = pending;
        const replies = await pending;
        draining = undefined;
        if (token !== generation) return;
        const items: ArchivedWorkspaceSummary[] = [];
        const seen = new Set<string>();
        for (const reply of replies) {
          if (reply.status === "rejected" || !Array.isArray(reply.value)) {
            failures.value++;
            continue;
          }
          for (const item of reply.value as ArchivedWorkspaceSummary[]) {
            const key = `${item.hostId}:${item.id}`;
            if (seen.has(key)) continue;
            seen.add(key);
            items.push(item);
          }
        }
        items.sort((a, b) => Date.parse(b.archivedAt) - Date.parse(a.archivedAt));
        targets = items.map(archived => ({ kind: "archived" as const, archived }));
        total.value = targets.length;
        targetsLoaded = true;
        loadingTargets.value = false;
      }
    }

    while (scanned.value < targets.length) {
      const batch = targets.slice(scanned.value, scanned.value + 3);
      const pending = Promise.allSettled(
        batch.map(async (target): Promise<MessageHit | null> => {
          const ref = target.kind === "active" ? target.agent : target.archived;
          const data = await api(`${agentPath(ref)}/search?q=${encodeURIComponent(term)}`);
          const first = data.locations[0];
          if (!first) return null;
          return target.kind === "active"
            ? { kind: "active", agent: target.agent, epoch: data.epoch, seq: first.seq, role: first.role }
            : { kind: "archived", archived: target.archived, epoch: data.epoch, seq: first.seq, role: first.role };
        }),
      );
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

    more.value = false;
    busy.value = false;
  }

  return {
    matches,
    scanned,
    total,
    busy,
    loadingTargets,
    cancelled,
    more,
    activeCount,
    archivedHostsCount,
    search,
    cancel,
    status,
  };
}
