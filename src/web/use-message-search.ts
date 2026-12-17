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

type HostPage = { hostId: string; cursor: string | null; seenCursors: Set<string>; done: boolean };

/**
 * The daemon has no cross-session search. Only scan after explicit user confirmation, three
 * sessions at a time, with cancellation at any point. Active and archived sessions are searched
 * separately so an active search never pays for archived history; archived search pages through
 * all history newest-first on demand.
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
  let hostPages: HostPage[] = [];
  let seenArchived = new Set<string>();
  let targetsLoaded = false;

  const matches = shallowRef<MessageHit[]>([]);
  const scanned = ref(0);
  const total = ref(0);
  const failures = ref(0);
  const busy = ref(false);
  const loadingTargets = ref(false);
  const hasMorePages = ref(false);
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
    hostPages = [];
    seenArchived = new Set();
    targetsLoaded = false;
    matches.value = [];
    scanned.value = total.value = failures.value = 0;
    busy.value = loadingTargets.value = hasMorePages.value = cancelled.value = false;
    more.value = true;
  }

  watch([query, scope], reset, { flush: "sync" });
  onScopeDispose(() => generation++);

  const status = computed(() => {
    if (loadingTargets.value && !scanned.value) return "Loading archived sessions from connected hosts…";
    if (!busy.value && !scanned.value && !cancelled.value && more.value) {
      if (scope() === "archived") {
        return archivedHostsCount.value
          ? "Search all archived sessions on connected hosts (newest first). Confirm to start."
          : "No connected host supports archived session search.";
      }
      return activeCount.value
        ? `Search ${activeCount.value} active session${activeCount.value === 1 ? "" : "s"} on connected hosts. Confirm to start.`
        : "No active sessions on connected hosts.";
    }
    const totalLabel = `${total.value}${hasMorePages.value ? "+" : ""}`;
    const progress = `${scanned.value} / ${totalLabel} sessions · ${matches.value.length} ${matches.value.length === 1 ? "match" : "matches"}`;
    const state = loadingTargets.value
      ? " · Loading older archived sessions…"
      : busy.value
        ? " · Searching…"
        : cancelled.value && more.value
          ? " · Cancelled"
          : "";
    return progress + (failures.value ? ` · ${failures.value} failed` : "") + state;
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
        hasMorePages.value = false;
      } else {
        hostPages = hosts()
          .filter(h => h.archivedAgentsFilter)
          .map(h => ({ hostId: h.id, cursor: null, seenCursors: new Set<string>(), done: false }));
        hasMorePages.value = hostPages.length > 0;
      }
      targetsLoaded = true;
    }

    while (true) {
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
        const batchHits: MessageHit[] = [];
        for (const reply of replies) {
          if (reply.status === "rejected") failures.value++;
          else if (reply.value) batchHits.push(reply.value);
        }
        if (batchHits.length) matches.value = [...matches.value, ...batchHits];
        scanned.value += batch.length;
      }

      const pendingHosts = hostPages.filter(h => !h.done);
      if (!pendingHosts.length) break;

      loadingTargets.value = true;
      const pending = Promise.allSettled(
        pendingHosts.map(h => {
          const params = new URLSearchParams({ paged: "1" });
          if (h.cursor) params.set("cursor", h.cursor);
          return api(`/hosts/${encodeURIComponent(h.hostId)}/archived-agents?${params}`);
        }),
      );
      draining = pending;
      const replies = await pending;
      draining = undefined;
      if (token !== generation) return;
      loadingTargets.value = false;

      const pageItems: ArchivedWorkspaceSummary[] = [];
      for (let i = 0; i < replies.length; i++) {
        const host = pendingHosts[i]!;
        const reply = replies[i]!;
        if (reply.status === "rejected" || !reply.value) {
          failures.value++;
          host.done = true;
          continue;
        }
        const raw = reply.value;
        const items: ArchivedWorkspaceSummary[] = Array.isArray(raw)
          ? raw
          : Array.isArray(raw.items)
            ? raw.items
            : [];
        const nextCursor: string | null = Array.isArray(raw)
          ? null
          : typeof raw.nextCursor === "string" && raw.nextCursor && !host.seenCursors.has(raw.nextCursor)
            ? raw.nextCursor
            : null;
        if (nextCursor) host.seenCursors.add(nextCursor);
        host.cursor = nextCursor;
        host.done = !nextCursor;
        for (const item of items) {
          const key = `${item.hostId}:${item.id}`;
          if (seenArchived.has(key)) continue;
          seenArchived.add(key);
          pageItems.push(item);
        }
      }
      hasMorePages.value = hostPages.some(h => !h.done);
      if (pageItems.length) {
        pageItems.sort((a, b) => Date.parse(b.archivedAt) - Date.parse(a.archivedAt));
        for (const archived of pageItems) targets.push({ kind: "archived", archived });
        total.value = targets.length;
      }
    }

    hasMorePages.value = false;
    more.value = false;
    busy.value = false;
  }

  return {
    matches,
    scanned,
    total,
    busy,
    loadingTargets,
    hasMorePages,
    cancelled,
    more,
    activeCount,
    archivedHostsCount,
    search,
    cancel,
    status,
  };
}
