import { onUnmounted, ref, shallowRef, type Ref } from "vue";
import type { AgentSummary, Board, BotSummary, DirectoryMessage, HostState, WorkspaceSummary } from "../shared/wire.ts";
import { DirectoryStore, comparePinnedFirst } from "./directory-store.ts";
import { openStream, type StreamState } from "./event-stream.ts";
import { safeGetItem, safeSetItem } from "./safe-storage.ts";
import type { Composer } from "./use-composer.ts";

function readJson<T>(key: string, fallback: T): T {
  try {
    return (JSON.parse(safeGetItem(key) ?? "null") as T) ?? fallback;
  } catch {
    return fallback;
  }
}

export function useDirectoryStream(instanceName: Ref<string>, onUnauthorized: () => void) {
  const board = shallowRef<Board>({ revision: 0, cards: [] });
  function applyBoard(next: Board) {
    // HTTP edits can finish after a newer SSE event, including one that emptied the board.
    if (directoryStream && next.revision >= board.value.revision) board.value = next;
  }
  const botSummary = shallowRef<BotSummary>();
  const hosts = shallowRef<HostState[]>([]);
  const directory = new DirectoryStore<WorkspaceSummary>({
    collapsed: readJson<string[]>("litepaseo-collapsed-projects", []),
    persist: (keys) => safeSetItem("litepaseo-collapsed-projects", JSON.stringify(keys)),
    compare: comparePinnedFirst,
  });
  const agentDirectory = new DirectoryStore<AgentSummary>({
    indexBy: (a) => [
      a.workspaceId ? `${a.hostId}:${a.workspaceId}` : null,
      a.parentAgentId && !a.parentServerId ? `parent:${a.hostId}:${a.parentAgentId}` : null,
      a.parentAgentId && a.parentServerId ? `remote-parent:${a.parentServerId}:${a.parentAgentId}` : null,
    ],
  });
  const directoryState = ref<StreamState>("closed");
  const directorySynced = ref(false);
  const serverVersion = ref("");
  let directoryStream: { close(): void } | null = null;

  function openDirectory(composer: Pick<Composer, "resetQueueSync" | "applyQueueSummary">, applyProjectPins: (pins: Record<string, number>) => void) {
    directoryStream?.close();
    directorySynced.value = false;
    directoryStream = openStream({
      url: () =>
        `/api/stream?queues=1&boardRevision=${board.value.revision}&generation=${encodeURIComponent(agentDirectory.generation)}&since=${agentDirectory.seq}` +
        `&wgeneration=${encodeURIComponent(directory.generation)}&wsince=${directory.seq}` +
        `&pgeneration=${encodeURIComponent(directory.emptyGeneration)}&psince=${directory.emptySeq}`,
      onState: (state) => {
        directoryState.value = state;
        if (state !== "live") directorySynced.value = false;
        if (state === "connecting") composer.resetQueueSync();
        if (state === "unauthorized") onUnauthorized();
      },
      onMessage: (data) => {
        const message = data as DirectoryMessage;
        if (message.type === "bot-summary") botSummary.value = message;
        else if (message.type === "board") applyBoard(message.board);
        else if (message.type === "project-pins") applyProjectPins(message.pins);
        else if (message.type === "queue-summary") {
          composer.applyQueueSummary(message.summary, message.version);
          if (agentDirectory.generation) directorySynced.value = true;
        }
        else if (message.type === "hosts") {
          hosts.value = message.hosts;
          if (message.instanceName !== undefined) instanceName.value = message.instanceName;
          if (message.version) serverVersion.value = message.version;
        }
        else if (message.type === "workspaces-snapshot")
          directory.applyCollection({ type: "snapshot", generation: message.generation, seq: message.seq, items: message.workspaces });
        else if (message.type === "workspaces-changes")
          directory.applyCollection({ type: "changes", generation: message.generation, seq: message.seq, changes: message.changes });
        else if (message.type === "empty-projects-snapshot")
          directory.applyEmptyProjects({ type: "snapshot", generation: message.generation, seq: message.seq, items: message.projects });
        else if (message.type === "empty-projects-changes")
          directory.applyEmptyProjects({ type: "changes", generation: message.generation, seq: message.seq, changes: message.changes });
        else {
          agentDirectory.apply(message);
          directorySynced.value = true;
        }
      },
    });
  }

  function closeDirectory() {
    directoryStream?.close();
    directoryStream = null;
    board.value = { revision: 0, cards: [] };
    directorySynced.value = false;
  }
  onUnmounted(closeDirectory);
  return { board, applyBoard, botSummary, hosts, directory, agentDirectory, directoryState, directorySynced, serverVersion, openDirectory, closeDirectory };
}
