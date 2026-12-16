import { ref, shallowRef, watch } from "vue";
import type { ArchivedWorkspaceSummary } from "../shared/wire.ts";

export function useBoardArchive(hosts: () => string[]) {
  const showArchived = ref(false), fetching = ref(false), archiveError = ref("");
  const archived = shallowRef<ArchivedWorkspaceSummary[]>([]);
  const cursors = shallowRef(new Map<string, string>());
  let request: AbortController;

  watch(() => showArchived.value ? JSON.stringify(hosts()) : "", (ids, _, cleanup) => {
    archived.value = [];
    cursors.value = new Map(hosts().map(id => [id, ""]));
    archiveError.value = "";
    fetching.value = false;
    if (!ids) return;
    request = new AbortController();
    cleanup(() => request.abort());
    void loadMore();
  }, { flush: "sync" });

  async function loadMore() {
    if (fetching.value) return;
    const { signal } = request;
    fetching.value = true;
    archiveError.value = "";
    const next = new Map(cursors.value);
    const items = new Map(archived.value.map(item => [item.hostId + ":" + item.id, item]));
    await Promise.all(Array.from(next, async ([host, cursor]) => {
      try {
        const response = await fetch(`/api/hosts/${encodeURIComponent(host)}/archived-agents?paged=1${cursor ? "&cursor=" + encodeURIComponent(cursor) : ""}`,
          { signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]), headers: { "x-litepaseo": "1" } });
        if (!response.ok) throw new Error();
        const page: { items: ArchivedWorkspaceSummary[]; nextCursor: string | null } = await response.json();
        for (const item of page.items) items.set(host + ":" + item.id, item);
        if (page.nextCursor) next.set(host, page.nextCursor);
        else next.delete(host);
      } catch {
        if (!signal.aborted) archiveError.value = "Could not load some archives. Try again.";
      }
    }));
    if (signal.aborted) return;
    cursors.value = next;
    archived.value = [...items.values()];
    fetching.value = false;
  }
  return { showArchived, archived, fetching, archiveError, cursors, loadMore };
}
