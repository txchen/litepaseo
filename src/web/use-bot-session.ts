import { computed, ref, shallowRef, watch } from "vue";
import type { AgentSummary, BotDispatch, BotFolder, BotMessage, BotSchedule, BotState, BotThread, Change } from "../shared/wire.ts";
import { openStream } from "./event-stream.ts";

function collection<T>(key: (item: T) => string) {
  const map = new Map<string, T>();
  const list = shallowRef<T[]>([]);
  let generation = "", seq = -1;
  return {
    list,
    clear() {
      generation = "";
      seq = -1;
      map.clear();
      list.value = [];
    },
    cursor: (prefix = "") => `${prefix}generation=${encodeURIComponent(generation)}&${prefix}since=${seq}`,
    apply(data: { generation: string; seq: number; snapshot?: T[]; changes?: Change<T>[] }) {
      if (data.snapshot) {
        map.clear();
        for (const item of data.snapshot) map.set(key(item), item);
      }
      for (const change of data.changes ?? []) {
        if (change.value) map.set(change.key, change.value);
        else map.delete(change.key);
      }
      generation = data.generation;
      seq = data.seq;
      list.value = [...map.values()];
    },
  };
}

/** The sidebar and the chat share one stream, even while a footer page replaces the chat. */
export function useBotSession(connected: () => boolean, onUnauthorized: () => void) {
  const state = shallowRef<BotState>();
  const live = ref(false);
  const threadId = ref<string | null>(null), agentKey = ref<string | null>(null);
  const settings = ref(false), panel = ref(false);
  const side = ref<"Dispatched" | "Knowledge" | "Schedules">("Dispatched");
  const menu = shallowRef<{ workspaceId: string; x: number; y: number } | null>(null);
  function openMenu(thread: BotThread, event: MouseEvent) {
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const pointer = event.type === "contextmenu" && (event.clientX !== 0 || event.clientY !== 0);
    menu.value = { workspaceId: thread.workspaceId, x: pointer ? event.clientX : rect.left, y: pointer ? event.clientY : rect.bottom + 4 };
  }
  const folders = collection<BotFolder>(f => f.id);
  const sortedFolders = computed(() =>
    [...folders.list.value].sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt - b.createdAt || a.id.localeCompare(b.id)),
  );
  const threads = collection<BotThread>(t => t.workspaceId);
  const agents = collection<AgentSummary>(a => a.key);
  const dispatches = collection<BotDispatch>(d => d.id);
  const schedules = collection<BotSchedule>(s => s.id);
  const thread = computed(() => threads.list.value.find(t => t.workspaceId === threadId.value));
  // Deduplicate active dispatches per target agent so follow-up sends to the same running agent don't double-count.
  const waitingDispatches = computed(() => {
    const byAgent = new Map<string, BotDispatch>();
    for (const d of dispatches.list.value) {
      if (d.notifyOnFinish === false || d.callbackStatus === "detached" || d.settledAt || (d.outcome !== "queued" && d.outcome !== "running")) continue;
      const key = `${d.botWorkspaceId}\n${d.targetHostId}:${d.targetAgentId}`;
      const existing = byAgent.get(key);
      if (!existing
        || (existing.state !== "needs_input" && d.state === "needs_input")
        || (existing.state === d.state && existing.outcome !== "running" && d.outcome === "running")
        || (existing.state === d.state && existing.outcome === d.outcome && d.createdAt > existing.createdAt)) {
        byAgent.set(key, d);
      }
    }
    return [...byAgent.values()];
  });

  // A notification, create or restore can select the thread before the stream contains it.
  let threadsSynced = false, awaitingThread = false, expectingNew = false, leftUnread = false;
  function select(id: string | null, expectNew = false) {
    leftUnread = false;
    if (threadId.value !== id) { agentKey.value = null; expectingNew = false; }
    threadId.value = id;
    if (expectNew && id && !thread.value) expectingNew = true;
    awaitingThread = !!id && !thread.value && (expectingNew || !threadsSynced);
    if (id && !thread.value && !awaitingThread && threads.list.value.length) {
      threadId.value = threads.list.value[0].workspaceId;
    }
  }
  function leaveUnread() {
    select(null);
    // Do not automatically reopen it (and mark it read) on the next stream delta.
    leftUnread = true;
  }
  watch(threads.list, list => {
    if (leftUnread) return;
    if (thread.value) { awaitingThread = false; expectingNew = false; }
    else if (threadsSynced && !expectingNew) {
      awaitingThread = false;
      select(list[0]?.workspaceId ?? null);
    } else if (!awaitingThread && list.length) select(list[0].workspaceId);
  });

  watch(connected, (enabled, _, cleanup) => {
    if (!enabled) return;
    let closed = false;
    const stream = openStream({
      url: () => `/api/bot/stream?${folders.cursor("f")}&${threads.cursor("t")}&${agents.cursor()}&${dispatches.cursor("d")}&${schedules.cursor("s")}`,
      onState(status) {
        if (closed) return;
        live.value = status === "live";
        if (status === "unauthorized") onUnauthorized();
      },
      onMessage(raw) {
        if (closed) return;
        const data = raw as BotMessage;
        if (data.type === "state") state.value = data.state;
        else if (data.type === "folders") folders.apply(data);
        else if (data.type === "threads") { threadsSynced = true; threads.apply(data); }
        else if (data.type === "dispatches") dispatches.apply(data);
        else if (data.type === "schedules") schedules.apply(data);
        else agents.apply(data);
      },
    });
    cleanup(() => {
      closed = true;
      stream.close();
      live.value = settings.value = panel.value = false;
      side.value = "Dispatched";
      menu.value = null;
      threadsSynced = awaitingThread = expectingNew = leftUnread = false;
      state.value = undefined;
      folders.clear();
      threads.clear();
      agents.clear();
      dispatches.clear();
      schedules.clear();
    });
  });
  return {
    state, live, threadId, thread, agentKey, select, leaveUnread, settings, panel, side, menu, openMenu,
    folders: sortedFolders, threads: threads.list, agents: agents.list, dispatches: dispatches.list, schedules: schedules.list, waitingDispatches,
  };
}

export type BotSession = ReturnType<typeof useBotSession>;
