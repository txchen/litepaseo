<script setup lang="ts">
import { AUTO_TITLE } from "./auto-title.ts";
import { trackViewingPresence } from "./viewing-presence.ts";
import { safeGetItem, safeRemoveItem, safeSetItem } from "./safe-storage.ts";
import { computed, defineAsyncComponent, nextTick, onUnmounted, provide, ref, shallowRef, watch } from "vue";
import type { AgentBackgroundWorkItem, AgentSummary, BoardCard, BotThread, ForkContextResult, HostState, ProviderSubagent, RewindMode, WorkspaceLabelDef, WorkspaceSummary } from "../shared/wire.ts";
import { comparePinnedFirst, type ProjectGroup } from "./directory-store.ts";
import { applyThreadMarker, buildMarkerChoices, resolveMarkerColor, type MarkerChoice } from "./thread-markers.ts";
import { useBotSession } from "./use-bot-session.ts";
import { useAppSession } from "./use-app-session.ts";
import { useDirectoryStream } from "./use-directory-stream.ts";
import { useCommandProfiles } from "./use-command-profiles.ts";
import { newId } from "./id.ts";
import { agentPath as path } from "./use-api.ts";
import { useComposer } from "./use-composer.ts";
import { useResizableWidth } from "./use-resizable-width.ts";
import { useThreadActions } from "./use-thread-actions.ts";
import { useWorkspaceTabs } from "./use-workspace-tabs.ts";
import ThreadMenu from "./ThreadMenu.vue";
import AgentTabMenu from "./AgentTabMenu.vue";
import RenameThread from "./RenameThread.vue";
import { boardCounts } from "./board-counts.ts";
import RenameAgent from "./RenameAgent.vue";
import ProjectMenu from "./ProjectMenu.vue";
import ProjectSettings from "./ProjectSettings.vue";
const ImagePreview = defineAsyncComponent(() => import("./ImagePreview.vue"));
import type { GalleryImage } from "./image-zoom.ts";
import Sidebar, { type Mode, type Tab } from "./Sidebar.vue";
import ChatHeader from "./ChatHeader.vue";
import ConversationView from "./ConversationView.vue";
import ComposerDock from "./ComposerDock.vue";
import SidePanel from "./SidePanel.vue";
import NewSession from "./NewSession.vue";
import Icon from "./Icon.vue";
import Settings from "./Settings.vue";
import HostsPage from "./HostsPage.vue";
import LoginPage from "./LoginPage.vue";
import type { UsageReport } from "./UsagePanel.vue";
import ConfirmDialog from "./ConfirmDialog.vue";
import { confirmAction, confirmRequest } from "./confirm.ts";
import { dialogOpen } from "./use-dialog.ts";
import { setBadge, setFavicon } from "./pwa.ts";
import { version as WEB_VERSION } from "../../package.json";
import SchedulesPage from "./SchedulesPage.vue";
import { TIMELINE_CONTEXT, parseFileLink, type FileLink, type TimelineContext } from "./timeline-display.ts";
import { applyTheme, theme } from "./theme.ts";
import { useSessionNavigation } from "./session-navigation.ts";
import { useBoardActions } from "./use-board-actions.ts";
import { clearPreviews } from "./ResultPreview.vue";
import type { CommandAction } from "./CommandCenter.vue";
const BotThreadList = defineAsyncComponent(() => import("./BotThreadList.vue"));
const BotPage = defineAsyncComponent(() => import("./BotPage.vue"));
const TasksPage = defineAsyncComponent(() => import("./TasksPage.vue"));
const HostSettings = defineAsyncComponent(() => import("./HostSettings.vue"));
const FileViewer = defineAsyncComponent(() => import("./FileViewer.vue"));
const TerminalPanel = defineAsyncComponent(() => import("./TerminalPanel.vue"));
const CommandCenter = defineAsyncComponent(() => import("./CommandCenter.vue"));
const ArchivedWorkspaces = defineAsyncComponent(() => import("./ArchivedWorkspaces.vue"));
const AddProjectDialog = defineAsyncComponent(() => import("./AddProjectDialog.vue"));
const ImportSessionDialog = defineAsyncComponent(() => import("./ImportSessionDialog.vue"));

// Compact layouts: the detail pane is a history entry, so the system back button or gesture
// returns to the list instead of leaving the app.
const compact = matchMedia("(max-width: 760px)");
const isCompact = ref(compact.matches);
const onCompactChange = (event: MediaQueryListEvent) => {
  isCompact.value = event.matches;
};
compact.addEventListener("change", onCompactChange);
/** Conversations kept rendered for switching back: fewer on phones, where memory is tighter. */
const CACHED_CONVERSATIONS = compact.matches ? 3 : 5;

const resizing = ref(false);
const { width: sidebarWidth, setWidth: setSidebarWidth, startResize, ...sidebarBounds } =
  useResizableWidth("litepaseo-sidebar-width", { min: 220, max: 520, initial: 300, direction: 1, perFrame: true }, resizing);
const { width: panelWidth, setWidth: setPanelWidth, startResize: startPanelResize, ...panelBounds } =
  useResizableWidth("litepaseo-panel-width", { min: 280, max: 900, initial: 420, direction: -1 }, resizing);

const {
  authInfo, authenticated, instanceName, instanceLabel, suggestionsReady, autoTitleReady,
  api, action, busy, error, loadAuth, login, signOut,
} = useAppSession({
  onEnter() {
    openDirectory(composer, applyProjectPins);
    void loadUsage();
    void composer.loadDictation();
  },
  onSignedOut(reason) {
    clearTitle();
    pendingBotDraft = null;
    composer.signedOut(reason);
    commandCenterOpen.value = false;
    navigation.clear();
    clearPreviews();
    pendingJump.value = null;
    if (reason === "user") {
      tabs.clear();
      bot.select(null);
      settingsHost.value = null;
      usage.value = null;
    }
    closeBotPanel();
    closeDirectory();
  },
  openBot,
  openSession,
});
const { board, applyBoard, botSummary, hosts, directory, agentDirectory, directoryState, directorySynced, serverVersion, openDirectory, closeDirectory } =
  useDirectoryStream(instanceName, () => signOut("ended"));
const boardActions = useBoardActions(board, applyBoard, api, action);

const selectedThread = ref<string | null>(null),
  hideDone = ref(safeGetItem("litepaseo-hide-done") === "true"),
  listMode = ref<"projects" | "recent" | "status">(
    safeGetItem("litepaseo-list-mode") === "status" ? "status" : safeGetItem("litepaseo-list-mode") === "recent" ? "recent" : "projects",
  ),
  selectedKey = ref<string | null>(null),
  conversation = ref<InstanceType<typeof ConversationView> | null>(null),
  /** The conversation whose first rows arrived (read marking waits for them). */
  readyKey = ref<string | null>(null),
  query = ref(""),
  detailOpen = ref(false);
const mode = ref<Mode>("projects");
const tab = ref<Tab>("chat");
const bot = useBotSession(() => authenticated.value && (mode.value === "bot" ||
  (tab.value === "board" && !!botSummary.value?.enabled && board.value.cards.some(c => c.botWorkspaceId))), () => signOut("ended"));

// O(1) per directory message: map lookups, not scans.
const active = computed(() => {
  agentDirectory.version.value;
  return agentDirectory.get(selectedKey.value) ?? null;
});
const activeThread = computed(() => {
  directory.version.value;
  return directory.get(selectedThread.value) ?? null;
});

const tabOwner = computed(() => selectedThread.value ?? selectedKey.value ?? "");
const tabs = useWorkspaceTabs(tabOwner, compact);
const { panel, togglePanel, terminalOpen, terminalActive, showConversation, activeFile, activeJump, openFile, resolveFile,
  fileViews, fileViewKey, saveFileView, reveal, revealDirectory, openLocalLink } = tabs;
const providerSubagents = shallowRef<ProviderSubagent[]>([]);
const backgroundWork = shallowRef<AgentBackgroundWorkItem[]>([]);
const contextCompacted = ref(false);
const openedSubagent = ref<string | null>(null);
function openSubagent(id: string | null) {
  openedSubagent.value = id;
  panel.value = "subagents";
}

const dispatchOrigin = shallowRef<{ workspaceId: string; title: string } | null>(null);
watch([tab, selectedThread, () => botSummary.value?.enabled, authenticated], async ([current, key, enabled, signedIn], _, cleanup) => {
  dispatchOrigin.value = null;
  if (!key || current !== "chat" || !signedIn || !enabled) return;
  let stale = false;
  cleanup(() => { stale = true; });
  const query = new URLSearchParams({ host: key.slice(0, key.indexOf(":")), workspace: key.slice(key.indexOf(":") + 1) });
  const origin = await api(`/bot/dispatch-origin?${query}`).catch(() => null);
  if (!stale) dispatchOrigin.value = origin;
});
const botPage = ref<InstanceType<typeof BotPage> | null>(null);
const botAgent = shallowRef<AgentSummary | null>(null);
const botReady = ref<string | null>(null);
const composing = computed(() => tab.value === "bot" ? botAgent.value : active.value);
const composingKey = computed(() => tab.value === "bot" ? botAgent.value?.key ?? null : selectedKey.value);
const currentView = () => tab.value === "bot" ? botPage.value?.conversation : conversation.value;
const composer = useComposer({
  active: composing,
  selectedKey: composingKey,
  authenticated,
  api,
  action,
  busy,
  showLatest: () => currentView()?.showLatest(),
  baselineSeqEnd: () => currentView()?.latestSeqEnd() ?? -1,
  suggestionSeqEnd: (key) => {
    const view = currentView();
    return view?.agentKey() === key ? view.suggestionSeqEnd : undefined;
  },
});
const { prompt, autosize, queueSummary, clearNativeSuggestions, dictationReady, showNotice } = composer;
function applySuggestionsState(state: { suggestions: boolean; autoTitle: boolean; reset?: boolean }) {
  suggestionsReady.value = state.suggestions;
  autoTitleReady.value = state.autoTitle;
  if (!state.suggestions || state.reset) clearNativeSuggestions();
}
function addTimelineTextToChat(key: string, text: string) {
  if (key !== composingKey.value || (!visibleBot.value && !timelineVisible.value) || !text) return;
  prompt.value = prompt.value.trim() ? `${prompt.value}\n\n${text}` : text;
  showNotice("Added to chat.");
  void nextTick(() => {
    if (key !== composingKey.value) return;
    autosize();
    const textarea = composer.element.value;
    textarea?.focus({ preventScroll: true });
    textarea?.setSelectionRange(textarea.value.length, textarea.value.length);
  });
}
function sendTimelineTextToChat(key: string, text: string) {
  if (key !== composingKey.value || (!visibleBot.value && !timelineVisible.value) || !text) return;
  void composer.sendText(text, false);
}
async function jumpSearch(seq: number, epoch: string) {
  const view = conversation.value;
  if (!view || view.epoch() !== epoch) { error.value = 'Conversation changed. Search again.'; return; }
  showConversation();
  if (compact.matches) panel.value = null;
  await view.jumpToPrompt(seq, true);
}
watch(() => active.value?.key ?? null, () => {
  providerSubagents.value = [];
  backgroundWork.value = [];
  contextCompacted.value = false;
  openedSubagent.value = null;
  if (panel.value === "subagents") panel.value = null;
});
const footerModel = shallowRef<{ key: string; modelId?: string | null; label: string } | null>(null);
watch(() => active.value?.key, () => { footerModel.value = null; });

const hostByServer = computed(() => new Map(hosts.value.flatMap(h => h.serverId ? [[h.serverId, h.id] as const] : [])));
const counts = computed<ReturnType<typeof boardCounts>>((prev) => {
  agentDirectory.version.value;
  const next = boardCounts(agentDirectory.items(), hostByServer.value, key => agentDirectory.get(key));
  return prev && prev.needs_input === next.needs_input && prev.running === next.running && prev.review === next.review ? prev : next;
});
const hostLabels = computed(() => new Map(hosts.value.map((h) => [h.id, h.label])));
const hostStates = computed(() => new Map(hosts.value.map((h) => [h.id, h.state])));
const settingsHost = ref<HostState | null>(null);
const delegatedAgents = computed(() => {
  agentDirectory.version.value;
  const a = active.value;
  if (!a) return [];
  directory.version.value;
  const server = hosts.value.find(h => h.id === a.hostId)?.serverId;
  const local = agentDirectory.indexed(`parent:${a.hostId}:${a.id}`, 50);
  const remote = server ? agentDirectory.indexed(`remote-parent:${server}:${a.id}`, 50) : [];
  return [...local, ...remote].sort((x, y) => y.activityAt - x.activityAt).slice(0, 50).map(child => {
    const ws = directory.get(`${child.hostId}:${child.workspaceId}`);
    const pr = ws?.pullRequest;
    const delegatedContext = [
      hostLabels.value.get(child.hostId) || child.hostId, ws?.name || child.project, ws?.branch,
      pr && `PR${pr.number ? " #" + pr.number : ""} ${pr.state}`,
      pr?.checksStatus && pr.checksStatus !== "none" && `CI ${pr.checksStatus}`,
    ].filter(Boolean).join(" · ");
    return { ...child, delegatedContext };
  });
});
const parentAgent = computed(() => {
  agentDirectory.version.value;
  const a = active.value;
  if (!a?.parentAgentId) return null;
  const host = a.parentServerId ? hostByServer.value.get(a.parentServerId) : a.hostId;
  return host ? agentDirectory.get(`${host}:${a.parentAgentId}`) ?? null : null;
});
const subagentSummary = computed(() => {
  const agents = delegatedAgents.value, subagents = providerSubagents.value;
  const total = agents.length + subagents.length;
  if (!total) return null;
  const attention = agents.filter((a) => a.attention).length;
  const waiting = agents.filter(a => a.state === "waiting").length;
  const working = agents.filter((a) => a.state === "running" && !a.attention).length + subagents.filter((s) => s.status === "running").length;
  const failed = agents.filter((a) => a.state === "failed").length + subagents.filter((s) => s.status === "failed").length;
  const label = attention ? `${attention} need${attention === 1 ? "s" : ""} input`
    : working ? `${working} working`
    : failed ? `${failed} failed`
    : waiting ? `${waiting} waiting`
    : `${total} subagent${total === 1 ? "" : "s"}`;
  return { total, label, tone: attention ? "attention" : working ? "running" : failed ? "error" : "idle" };
});
const threadAgents = computed(() => {
  agentDirectory.version.value;
  return agentDirectory.indexed(selectedThread.value, Math.max(50, agentDirectory.indexedSize(selectedThread.value)));
});
const sessionCount = computed(() => {
  directory.version.value;
  return directory.total;
});
const viewSize = computed(() => {
  directory.version.value;
  return directory.size;
});
const projectCount = computed(() => {
  directory.version.value;
  return directory.projectCount;
});
watch(listMode, (mode) => safeSetItem("litepaseo-list-mode", mode));

// Host scope for the sidebar. Each host keeps its own incrementally maintained view.
const hostFilter = ref<string | null>(safeGetItem("litepaseo-host-filter"));
watch(
  hostFilter,
  (id) => {
    directory.setHost(id);
    agentDirectory.setHost(id);
    if (id) safeSetItem("litepaseo-host-filter", id);
    else safeRemoveItem("litepaseo-host-filter");
  },
  { immediate: true },
);
watch(hosts, (list) => {
  if (hostFilter.value && list.length && !list.some((h) => h.id === hostFilter.value))
    hostFilter.value = null;
});
const workspaceCwd = computed(() => activeThread.value?.directory || active.value?.cwd || "");
/** A deep-linked file or directory (`/?session=…&file=…`), opened once its thread is known. */
const pendingLink = ref<Exclude<FileLink, { kind: "copy" }> | null>(null);
watch([pendingLink, active, selectedThread], ([pending, a, thread]) => {
  if (!pending || a?.key !== pending.session || (a.workspaceId && !thread)) return;
  pendingLink.value = null;
  openLocalLink(pending);
});
const markdownSettled = computed(() => directoryState.value === "live"
  && hostStates.value.get(active.value?.hostId ?? "") === "connected"
  && active.value?.turnActive === false);
/** A rewind in flight (one at a time); the timeline is replaced when it lands. */
const rewinding = ref(false);
async function rewindTo(messageId: string, text: string, mode: RewindMode) {
  const a = active.value;
  if (!a || rewinding.value) return;
  rewinding.value = true;
  error.value = "";
  try {
    await api(path(a) + "/rewind", "POST", { messageId, mode }, 120_000);
    if (mode !== "files" && selectedKey.value === a.key && !prompt.value.trim()) {
      prompt.value = text;
      void nextTick(autosize);
    }
    if (selectedKey.value === a.key)
      showNotice(mode === "files" ? "Files rewound." : mode === "both" ? "Conversation and files rewound." : "Conversation rewound.");
  } catch (e) {
    error.value = String((e as Error).message);
  } finally {
    rewinding.value = false;
  }
}
const timelineContext = shallowRef<TimelineContext>({ base: "", cwd: "" });
/** Undefined until the host list arrives; meanwhile images Paseo saved are assumed readable. */
const activeHostLocal = computed(() => {
  const host = hosts.value.find((h) => h.id === active.value?.hostId);
  return host ? !!host.local : undefined;
});
watch([active, workspaceCwd, activeHostLocal], ([a, workspace, localHost]) => {
  const base = a ? "/api" + path(a) : "";
  const modes = a?.rewind ?? [];
  const current = timelineContext.value;
  if (base !== current.base || (a?.cwd ?? "") !== current.cwd || workspace !== current.workspace || localHost !== current.localHost || modes.join() !== (current.rewindModes ?? []).join())
    timelineContext.value = {
      base, cwd: a?.cwd ?? "", session: a?.key, workspace, localHost,
      rewindModes: modes, rewinding, rewind: (id, text, mode) => void rewindTo(id, text, mode),
      subagents: providerSubagents, openSubagent,
    };
}, { immediate: true });
provide(TIMELINE_CONTEXT, timelineContext);
const lightbox = ref<{ images: GalleryImage[]; index: number } | null>(null);
function quoteImage(path: string) {
  if (!composingKey.value) return;
  if (tab.value !== "bot") showConversation();
  addTimelineTextToChat(composingKey.value, path);
}
const timelineImage = ".file-view .file-image, .file-view .file-markdown img, .row-assistant .prose img, .row-user .user-images img, .row-user .system-notice-card .prose img, .row-user .dispatch-card .prose img, .tool-thumbnail img";
function onTimelineClick(event: MouseEvent) {
  const target = event.target as HTMLElement | null;
  if (event.defaultPrevented && target?.closest(".file-view")) return;
  const thumbnail = target?.closest?.(".tool-thumbnail");
  const clickedImage = thumbnail ? thumbnail.querySelector("img") : target;
  if (thumbnail && (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey)) return;
  if (clickedImage instanceof HTMLImageElement && clickedImage.matches(timelineImage) && !clickedImage.closest("[inert]") && event.currentTarget instanceof HTMLElement) {
    const images: GalleryImage[] = [];
    let index = -1;
    for (const img of Array.from(event.currentTarget.querySelectorAll<HTMLImageElement>(timelineImage))) {
      const src = img.currentSrc || img.src;
      if (!src || !img.getClientRects().length || img.closest("[inert]")) continue;
      const entry = { src, alt: img.alt };
      if (images.at(-1)?.src !== src) images.push(entry);
      if (img === clickedImage) {
        index = images.length - 1;
        images[index] = entry;
      }
    }
    if (index >= 0) {
      event.preventDefault();
      lightbox.value = { images, index };
      return;
    }
  }
  // Local links (rewritten by rewriteFileLinks): open a file tab, show a directory in the Files
  // panel, or copy a path this app cannot open. Modified clicks open the deep link in a new tab.
  const link = target?.closest?.(".prose a, a.codex-file-link");
  const file = parseFileLink(link?.getAttribute("href"));
  if (!file) return;
  if (file.kind === "copy") {
    event.preventDefault();
    const fallback = () => showNotice(`Can't open this here. Path: ${file.path}`);
    if (navigator.clipboard) navigator.clipboard.writeText(file.path).then(() => showNotice(`Copied path: ${file.path}`), fallback);
    else fallback();
    return;
  }
  if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  if (file.session !== selectedKey.value) select(file.session);
  openLocalLink(file);
}

let searchTimer: ReturnType<typeof setTimeout> | undefined;

// Search and label filter: the matching set is built once per query and then maintained incrementally.
const labelFilter = ref<string | null>(null);
function applyDirectoryFilter() {
  const needle = query.value.trim().toLowerCase();
  const lbl = labelFilter.value;
  const hide = hideDone.value;
  if (!needle && !lbl && !hide) {
    directory.setFilter(null);
    agentDirectory.setFilter(null);
    return;
  }
  const labels = hostLabels.value;
  directory.setFilter(
    (w) => {
      if (hide && w.state === "done") return false;
      if (lbl && !(w.labels ?? []).some(l => l.toLowerCase() === lbl.toLowerCase())) return false;
      if (!needle) return true;
      return `${w.name}\n${w.project}\n${w.branch ?? ""}\n${w.directory}\n${(w.labels ?? []).join(" ")}\n${labels.get(w.hostId) ?? ""}`
        .toLowerCase()
        .includes(needle);
    },
    (p) =>
      !lbl &&
      `${p.name}\n${p.rootPath}\n${labels.get(p.hostId) ?? ""}`
        .toLowerCase()
        .includes(needle),
    hide && !needle && !lbl,
  );
  agentDirectory.setFilter(
    needle
      ? (a) =>
          `${a.title ?? ""}\n${a.project}\n${a.cwd}\n${labels.get(a.hostId) ?? ""}\n${a.provider}`
            .toLowerCase()
            .includes(needle)
      : null,
  );
}
watch(query, () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(applyDirectoryFilter, 120);
});
watch(labelFilter, () => applyDirectoryFilter());
watch(hideDone, hide => { safeSetItem("litepaseo-hide-done", String(hide)); applyDirectoryFilter(); }, { immediate: true });

function select(key: string) {
  setTab("chat");
  newSession.value = null;
  selectedKey.value = key;
  const agent = agentDirectory.get(key);
  selectedThread.value = agent?.workspaceId ? `${agent.hostId}:${agent.workspaceId}` : null;
  openDetail();
}
function selectThread(key: string) {
  setTab("chat");
  newSession.value = null;
  selectedThread.value = key;
  selectedKey.value = agentDirectory.indexed(key, 1)[0]?.key ?? null;
  openDetail();
}
// An agent that arrives after its selection (new session, notification tap) finds its thread;
// a thread whose agent is not known yet picks one when it arrives.
watch(active, (a) => {
  if (a?.workspaceId && !selectedThread.value) {
    selectedThread.value = `${a.hostId}:${a.workspaceId}`;
    if (!pendingLink.value) showConversation();
  }
});
watch(threadAgents, (list) => {
  if (selectedThread.value && list.length && !list.some((a) => a.key === selectedKey.value))
    selectedKey.value = list[0].key;
});

function openDetail() {
  if (compact.matches && !history.state?.litepaseoDetail) history.pushState({ litepaseoDetail: true }, "");
  detailOpen.value = true;
}
function closeDetail() {
  if (history.state?.litepaseoDetail) history.back();
  else {
    detailOpen.value = false;
    if (tab.value === "board") switchMode(mode.value);
  }
}
function onPopState() {
  if (!history.state?.botPanel) bot.panel.value = false;
  if (detailOpen.value && !history.state?.litepaseoDetail) {
    detailOpen.value = false;
    if (tab.value === "board") switchMode(mode.value);
    newSession.value = null;
    bot.settings.value = false;
  }
}
window.addEventListener("popstate", onPopState);
// Board and footer pages keep the current list; only conversations change the sidebar.
function setTab(next: Tab) {
  if (next === "chat") mode.value = "projects";
  if (next === "bot") mode.value = "bot";
  if (next !== "bot") {
    pendingBotDraft = null;
    closeBotPanel();
    bot.settings.value = false;
    botAgent.value = null;
    botReady.value = null;
  }
  tab.value = next;
}
function switchMode(next: Mode) {
  const view = next === "bot" ? "bot" : "chat";
  if (tab.value === view) return;
  setTab(view);
  newSession.value = null;
}
function openProjectsStatus() {
  listMode.value = "status";
  switchMode("projects");
  if (compact.matches && detailOpen.value) closeDetail();
}
function openTab(next: Tab) {
  setTab(next);
  if (next !== "chat") newSession.value = null;
  if (next !== "chat" || selectedKey.value || newSession.value) openDetail();
  else closeDetail();
}

function openBot(id?: string, expectNew = false) {
  if (id) bot.select(id, expectNew);
  bot.settings.value = false;
  if (compact.matches) closeBotPanel();
  openTab("bot");
}
function openCardBot(workspaceId: string) {
  if (bot.state.value && !bot.threads.value.some(t => t.workspaceId === workspaceId)) {
    error.value = "That Bot thread is archived or no longer available.";
    return;
  }
  openBot(workspaceId);
}
function openBotSettings() {
  openBot();
  bot.settings.value = !!bot.state.value?.config?.enabled;
}
function createBotThread(folderId?: string | null) {
  void action(async () => {
    const result = await api("/bot/threads", "POST", folderId ? { folderId } : {}, 180_000);
    if (authenticated.value && mode.value === "bot") openBot(result.workspaceId, true);
  });
}
// The new thread and its agent may arrive on the Bot stream after the create request.
let pendingBotDraft: { workspaceId: string; text: string } | null = null;
watch(bot.threadId, id => {
  if (pendingBotDraft && pendingBotDraft.workspaceId !== id) pendingBotDraft = null;
});
watch(botAgent, agent => {
  if (!pendingBotDraft || agent?.workspaceId !== pendingBotDraft.workspaceId || tab.value !== "bot") return;
  prompt.value = [prompt.value, pendingBotDraft.text].filter(Boolean).join("\n\n");
  pendingBotDraft = null;
  void nextTick(autosize);
});
function startInBot(card: BoardCard) {
  if (busy.value || card.botWorkspaceId) return;
  void action(async () => {
    const { workspaceId } = await api("/bot/threads", "POST", { title: card.title.slice(0, 200) }, 180_000);
    if (!authenticated.value) return;
    // Thread creation can take minutes. Don't replace a link made in the meantime.
    const current = board.value.cards.find(c => c.id === card.id);
    if (!current || current.botWorkspaceId) throw new Error("Bot thread created, but the task was removed or linked elsewhere.");
    const path = `/board/cards/${encodeURIComponent(card.id)}`;
    applyBoard(await api(path, "PATCH", { botWorkspaceId: workspaceId, column: "Doing" }));
    if (!authenticated.value || tab.value !== "board") return;
    const text = [current.title, current.description, `Task ID: ${card.id}`].filter(Boolean).join("\n\n");
    pendingBotDraft = { workspaceId, text };
    openBot(workspaceId, true);
  });
}
function backFromBot() {
  if (compact.matches) closeDetail();
  else if (bot.settings.value) bot.settings.value = false;
  else switchMode("projects");
}
// The mobile drawer is one extra entry over the normal app detail, never a second list.
function closeBotPanel() {
  if (history.state?.botPanel) history.back();
  bot.panel.value = false;
}
function toggleBotPanel() {
  if (bot.panel.value) return closeBotPanel();
  if (compact.matches) history.pushState({ litepaseoDetail: true, botPanel: true }, "");
  bot.panel.value = true;
}
function openBotSchedules() {
  openBot();
  bot.side.value = "Schedules";
  if (!bot.panel.value) toggleBotPanel();
}
watch(isCompact, compact => {
  closeBotPanel();
  if (compact && detailOpen.value && (tab.value === "bot" || tab.value === "board")) openDetail();
});

const sidebar = ref<InstanceType<typeof Sidebar> | null>(null);
const botThreadList = ref<InstanceType<typeof BotThreadList> | null>(null);
const composerDock = ref<InstanceType<typeof ComposerDock> | null>(null);
const newSessionRef = ref<InstanceType<typeof NewSession> | null>(null);
const newSession = ref<{
  hostId: string | null;
  cwd: string | null;
  project: { key: string | null; name: string; projectId?: string; iconRevision?: string | null } | null;
  workspaceId?: string | null;
  workspaceName?: string | null;
  forkContext?: ForkContextResult | null;
  profileId?: string | null;
} | null>(null);

const commandCenterOpen = ref(false), startRecent = ref(false);
watch(commandCenterOpen, open => {
  if (!open) { startRecent.value = false; return; }
  const hid = activeThread.value?.hostId;
  if (hid && !hostLabelDefs.value[hid]) void loadHostLabels(hid);
});
const commandControls = computed(() => tab.value === "bot" ? botPage.value?.dock : newSession.value ? newSessionRef.value : composerDock.value);
const commandPicker = computed(() => commandControls.value?.pickerContext());
function previewAgent(key: string) {
  agentDirectory.version.value;
  return agentDirectory.indexed(key, 1)[0];
}
const archivedOpen = ref(false);
const agentArchive = ref<{ hostId: string; workspaceId: string }>();
const addProjectOpen = ref(false);
const importSessionOpen = ref(false);
const hostLabelDefs = shallowRef<Record<string, WorkspaceLabelDef[]>>({});
const hostLabelColors = computed<Record<string, Map<string, string>>>(() => {
  const out: Record<string, Map<string, string>> = {};
  for (const [hid, defs] of Object.entries(hostLabelDefs.value)) {
    out[hid] = new Map(defs.map(d => [d.name.toLowerCase(), d.color]));
  }
  return out;
});
const hostLabelRequests = new Map<string, number>();
async function loadHostLabels(hostId: string) {
  const req = (hostLabelRequests.get(hostId) ?? 0) + 1;
  hostLabelRequests.set(hostId, req);
  try {
    const res = await api(`/hosts/${encodeURIComponent(hostId)}/labels`);
    if (hostLabelRequests.get(hostId) === req && Array.isArray(res.labels)) {
      hostLabelDefs.value = { ...hostLabelDefs.value, [hostId]: res.labels };
    }
  } catch { /* Offline or legacy host falls back to built-in preset markers. */ }
}
function markThread(thread: WorkspaceSummary, marker: MarkerChoice | null) {
  if (busy.value) return;
  const existing = thread.labels ?? [];
  if (!marker && !existing.length) return;
  if (marker && existing.length === 1 && existing[0].toLowerCase() === marker.name.toLowerCase()) return;
  const colorMap = new Map((hostLabelDefs.value[thread.hostId] ?? []).map(d => [d.name.toLowerCase(), d.color]));
  void action(async () => {
    const changed = await applyThreadMarker({
      api,
      labelsEndpoint: `/hosts/${encodeURIComponent(thread.hostId)}/workspaces/${encodeURIComponent(thread.id)}/labels`,
      existingLabels: existing,
      marker,
      colorOf: (name) => resolveMarkerColor(name, colorMap),
    });
    if (changed) void loadHostLabels(thread.hostId);
  });
}

async function rewindLatestFromCommandCenter() {
  const a = active.value;
  const modes = a?.rewind ?? [];
  if (!a || !modes.length) return;
  const latest = conversation.value?.latestRewindableMessage();
  if (!latest) {
    showNotice("No rewindable turn found in the loaded conversation.");
    return;
  }
  const mode: RewindMode = modes.includes("both") ? "both" : modes[0]!;
  const label = mode === "both" ? "conversation and files" : mode === "files" ? "files" : "conversation";
  const preview = latest.text.trim().slice(0, 120);
  const ok = await confirmAction({
    title: "Rewind latest turn?",
    message: `Rewind ${label} back to: “${preview}${latest.text.length > 120 ? "…" : ""}”`,
    confirmLabel: "Rewind",
    danger: mode !== "conversation",
  });
  if (ok) void rewindTo(latest.messageId, latest.text, mode);
}

const allWorkspaces = computed(() => {
  directory.version.value;
  return [...directory.items()].sort(comparePinnedFirst);
});
const allAgents = computed(() => {
  agentDirectory.version.value;
  return [...agentDirectory.items()].sort((a, b) => b.activityAt - a.activityAt);
});

const { draftHostId, profileActions } = useCommandProfiles({
  commandCenterOpen, newSession, newSessionRef, active, hostFilter, hosts, api, action, showNotice, openProfileDraft,
});
function openProfileDraft(hostId: string, profileId: string) {
  const sameHostRecent = allWorkspaces.value.find((w) => w.hostId === hostId);
  setTab("chat");
  selectedThread.value = null;
  selectedKey.value = null;
  newSession.value = {
    hostId,
    cwd: sameHostRecent?.rootPath ?? null,
    project: sameHostRecent
      ? { key: sameHostRecent.projectKey, name: sameHostRecent.project, projectId: sameHostRecent.projectId, iconRevision: sameHostRecent.projectIconRevision }
      : null,
    profileId,
  };
  openDetail();
}

const commandActions = computed<CommandAction[]>(() => {
  const list: CommandAction[] = [
    { id: "new-session", label: "New session", sub: "Start a new workspace conversation", icon: "plus", shortcut: "N", run: () => startNew() },
    { id: "import-session", label: "Import CLI session", sub: "Resume an existing Claude, Codex, Pi or Antigravity session", icon: "download", run: () => { importSessionOpen.value = true; } },
    { id: "add-project", label: "Add project", sub: "Open existing folder, clone from GitHub, or create new folder", icon: "folder", run: () => { addProjectOpen.value = true; } },
    { id: "archived", label: "Archived workspaces", sub: "View and restore archived workspaces", icon: "archive", run: () => { archivedOpen.value = true; } },
    { id: "status-view", label: "Show workspaces by status", sub: "Group active workspaces by Needs you, Running and Unread", icon: "activity", run: () => openProjectsStatus() },
    { id: "board", label: "Open Tasks", icon: "board", run: () => openTab("board") },
    { id: "schedules", label: "Open Schedules", icon: "clock", run: () => openTab("schedules") },
    { id: "hosts", label: "Manage Hosts", icon: "server", run: () => openTab("hosts") },
    { id: "settings", label: "Open Settings", icon: "gear", run: () => openTab("settings") },
    { id: "sessions", label: "Recent and archived sessions", icon: "clock", page: "sessions", shortcut: "Alt+`" },
    { id: "messages", label: "Search messages across hosts", icon: "search", page: "messages" },
    { id: "theme", label: "Change theme", icon: "sun", sub: theme.value, children: (["system", "light", "dark"] as const).map(choice => ({
      id: choice, label: choice[0]!.toUpperCase() + choice.slice(1), icon: theme.value === choice ? "check" : "sun", run: () => applyTheme(choice),
    })) },
    { id: "host-filter", label: "Filter sidebar by host", icon: "server", children: [{ id: "", label: "All hosts" }, ...hosts.value].map(h => ({
      id: h.id, label: h.label, icon: (hostFilter.value ?? "") === h.id ? "check" : "server", run: () => { hostFilter.value = h.id || null; },
    })) },
  ];
  const profiles = profileActions.value;
  if (tab.value !== "bot" && profiles.length) list.push({ id: "profiles", label: "Apply profile", icon: "sliders", children: profiles });
  if (tab.value !== "bot" && !newSession.value && active.value) {
    const a = active.value;
    const t = activeThread.value;
    if (a.workspaceId) {
      if (hosts.value.find(h => h.id === a.hostId)?.archivedAgentsFilter)
        list.push({ id: "archived-agents", label: "Archived agents", sub: t?.name || a.project, icon: "archive",
          run: () => { agentArchive.value = { hostId: a.hostId, workspaceId: a.workspaceId! }; } });
      list.unshift({ id: "new-agent", label: "New agent in workspace", sub: t?.name || a.project, icon: "bot", run: () => startNewAgentInWorkspace() });
    }
    list.push({ id: "rename-agent", label: "Rename current agent session", sub: a.title || a.provider, icon: "edit", run: () => { renamingAgent.value = a; } });
    if (threadAgents.value.length > 1) {
      list.push({ id: "close-agent", label: "Close current agent session", sub: a.title || a.provider, icon: "close", run: () => void closeAgent(a) });
    }
    if (a.rewind?.length) {
      list.unshift({ id: "rewind-latest", label: "Rewind latest turn", sub: a.title || a.provider, icon: "undo", run: () => void rewindLatestFromCommandCenter() });
    }
    list.unshift(
      { id: "prompts", label: "Jump to prompt", icon: "chat", page: "prompts" },
      { id: "file-search", label: "Open file", icon: "file", page: "files" },
      { id: "panel-files", label: "Toggle Files panel", icon: "folder", run: () => togglePanel("files") },
      { id: "panel-changes", label: "Toggle Changes panel", icon: "file", run: () => togglePanel("changes") },
      { id: "panel-search", label: "Search conversation", icon: "search", run: () => togglePanel("search") },
      { id: "terminal", label: "Open Terminal", icon: "terminal", run: () => tabs.openTerminal() },
    );
    if (t) {
      const markerItems = buildMarkerChoices(hostLabelDefs.value[t.hostId]);
      list.push(
        {
          id: "mark",
          label: "Mark workspace",
          sub: t.labels?.[0] ?? "None",
          icon: "layers",
          children: [
            { id: "mark-none", label: "None", icon: "close", run: () => markThread(t, null) },
            ...markerItems.map(m => ({ id: `mark-${m.name}`, label: m.name, icon: "layers", run: () => markThread(t, m) })),
          ],
        },
        { id: "fork", label: "Fork conversation", sub: t.name, icon: "branch", run: () => void forkThread(t) },
        { id: "rename", label: "Rename workspace", sub: t.name, icon: "edit", run: () => { renaming.value = t; } },
        { id: "archive", label: "Archive workspace", sub: t.name, icon: "archive", run: () => void archiveThread(t) },
      );
    }
  }
  const choices = commandControls.value?.thinkingChoices() ?? [];
  if (choices.length) list.unshift({ id: "thinking", label: "Change thinking level", icon: "brain",
    children: choices.map(t => ({ id: t.id, label: t.label, icon: "brain", run: t.run })) });
  if (commandPicker.value) list.unshift({ id: "model", label: "Switch model", sub: commandPicker.value.current ?? "", icon: "sparkle", shortcut: "⌘/", page: "models" });
  return list;
});

async function restoreArchivedWorkspace(hostId: string, workspaceId: string) {
  await action(async () => {
    await api(`/hosts/${encodeURIComponent(hostId)}/workspaces/${encodeURIComponent(workspaceId)}/restore`, "POST", {});
  });
}

function focusSidebarSearch() {
  if (detailOpen.value && compact.matches) {
    // Mobile detail (and the Bot tools drawer over it) hides the sidebar until popstate.
    if (history.state?.litepaseoDetail) {
      window.addEventListener("popstate", focusSidebarSearch, { once: true });
      closeDetail();
      return;
    }
    closeDetail();
  }
  void nextTick(() => (mode.value === "bot" ? botThreadList.value : sidebar.value)?.focusSearch());
}
function onGlobalKey(event: KeyboardEvent) {
  if (event.defaultPrevented) return;
  const target = event.target as HTMLElement | null;
  const typing = !!target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
  if (event.key === "Escape" && lightbox.value) {
    lightbox.value = null;
    return;
  }
  const mod = event.metaKey || event.ctrlKey;
  if (mod && event.key.toLowerCase() === "k" && authenticated.value) {
    if (document.querySelector("dialog:modal") || (dialogOpen() && !commandCenterOpen.value)) return;
    event.preventDefault();
    commandCenterOpen.value = !commandCenterOpen.value;
    return;
  }
  // Page shortcuts must not act behind a modal dialog.
  if (dialogOpen()) return;
  if (mod && (event.key === "/" || event.key === "?" || event.code === "Slash") && ((tab.value === "chat" && (active.value || newSession.value)) || (tab.value === "bot" && botAgent.value))) {
    event.preventDefault();
    if (newSession.value) {
      if (event.shiftKey) newSessionRef.value?.cycleThinking();
      else newSessionRef.value?.focusModel();
    } else {
      if (event.shiftKey) commandControls.value?.cycleThinking();
      else commandControls.value?.focusModel();
    }
    return;
  }
  if (mod && event.key.toLowerCase() === "z" && !event.shiftKey && !typing && archiveUndo.value) {
    event.preventDefault();
    void undoArchive();
    return;
  }
  if (event.key === "/" && !typing && !mod) {
    event.preventDefault();
    if (!event.repeat) focusSidebarSearch();
  } else if (event.key === "n" && !typing && !mod && !event.altKey && authenticated.value && !newSession.value) {
    event.preventDefault();
    startNew();
  } else if (event.key === "Escape" && sidebar.value?.isSearchInput(target) && query.value) {
    query.value = "";
  }
}
window.addEventListener("keydown", onGlobalKey);

function startNew(group?: ProjectGroup<WorkspaceSummary>) {
  // Without a project, start where you worked last: the most recent thread in the current view.
  const recent = group ? group.items.at(0) : directory.range(0, 1)[0];
  const empty = !recent && group ? group.emptyProjects?.values().next().value : undefined;
  setTab("chat");
  selectedThread.value = null;
  selectedKey.value = null;
  newSession.value = {
    hostId: recent?.hostId ?? empty?.hostId ?? hostFilter.value ?? active.value?.hostId ?? null,
    cwd: recent?.rootPath ?? empty?.rootPath ?? null,
    project: recent
      ? { key: recent.projectKey, name: recent.project, projectId: recent.projectId, iconRevision: recent.projectIconRevision }
      : empty
        ? { key: empty.projectKey, name: empty.name, projectId: empty.projectId, iconRevision: empty.iconRevision }
        : null,
  };
  openDetail();
}
function startNewAgentInWorkspace() {
  const a = active.value;
  const t = activeThread.value;
  if (!a || !a.workspaceId) return;
  const cwd = workspaceCwd.value || a.cwd;
  setTab("chat");
  selectedThread.value = null;
  selectedKey.value = null;
  newSession.value = {
    hostId: a.hostId,
    cwd,
    project: t
      ? { key: t.projectKey, name: t.project, projectId: t.projectId, iconRevision: t.projectIconRevision }
      : { key: a.projectKey, name: a.project },
    workspaceId: a.workspaceId,
    workspaceName: t?.name || a.title || a.project,
  };
  openDetail();
}
const renamingAgent = shallowRef<AgentSummary | null>(null);
const agentTabMenu = shallowRef<{ agent: AgentSummary; x: number; y: number } | null>(null);
function openAgentTabMenu(a: AgentSummary, event: MouseEvent) {
  agentTabMenu.value = { agent: a, x: event.clientX, y: event.clientY };
}
const titleNotice = shallowRef<{ text: string; pending?: boolean; undo?: () => void }>();
let titleTimer: ReturnType<typeof setTimeout> | undefined;
function clearTitle() {
  clearTimeout(titleTimer);
  titleNotice.value = undefined;
}
provide(AUTO_TITLE, computed(() => autoTitleReady.value ? autoTitle : null));
function autoTitle(agent: AgentSummary, thread?: BotThread) {
  if (busy.value || titleNotice.value?.pending) return;
  clearTitle();
  const pending = { text: "Generating title…", pending: true };
  titleNotice.value = pending;
  void action(async () => {
    try {
      const base = thread ? `/bot/threads/${encodeURIComponent(thread.workspaceId)}` : path(agent);
      const { title, previousTitle } = await api(base + (thread ? "/auto-title" : "/generate-title"), "POST",
        thread ? { agentId: agent.id } : undefined, 30_000);
      if (titleNotice.value !== pending) return;
      const prev = previousTitle?.trim() ?? "";
      const undo = () => {
        if (busy.value) return;
        clearTitle();
        void action(() => api(base + "/title", "POST", { title: prev }));
      };
      titleNotice.value = { text: `Title updated to “${title}”`, undo: prev.length > 0 && prev.length <= 200 && prev !== title ? undo : undefined };
      titleTimer = setTimeout(clearTitle, 7000);
    } finally {
      if (titleNotice.value === pending) clearTitle();
    }
  });
}
onUnmounted(clearTitle);
async function renameAgent(title: string) {
  const agent = renamingAgent.value;
  if (!agent) return;
  await action(async () => {
    await api(path(agent) + "/title", "POST", { title });
    renamingAgent.value = null;
  });
}
async function closeAgent(a: AgentSummary) {
  const name = a.title || a.provider || "this session";
  const running = a.turnActive || a.attention || a.state === "waiting";
  const message = running
    ? "This session is still active. Closing it archives the session and removes its tab; the host keeps its history."
    : "It leaves this workspace’s tabs; the host keeps its history.";
  if (!(await confirmAction({ title: `Close “${name}”?`, message, confirmLabel: "Close session", danger: running }))) return;
  await action(async () => {
    await api(path(a) + "/archive", "POST", {});
    if (selectedKey.value === a.key) {
      const next = threadAgents.value.find((other) => other.key !== a.key);
      if (next) selectedKey.value = next.key;
    }
  });
}
async function forkThread(thread: WorkspaceSummary) {
  const agent = agentDirectory.indexed(thread.key, 1)[0] ?? (active.value?.workspaceId === thread.id ? active.value : null);
  if (!agent) {
    error.value = "No active agent found to fork in this workspace.";
    return;
  }
  await action(async () => {
    const forkContext = (await api(path(agent) + "/fork-context", "POST", {}, 60_000)) as ForkContextResult;
    setTab("chat");
    selectedThread.value = null;
    selectedKey.value = null;
    newSession.value = {
      hostId: thread.hostId,
      cwd: thread.rootPath,
      project: { key: thread.projectKey, name: thread.project, projectId: thread.projectId, iconRevision: thread.projectIconRevision },
      workspaceName: thread.name,
      forkContext,
    };
    openDetail();
  });
}
function sendReviewToAgent(reviewPrompt: string) {
  prompt.value = prompt.value.trim() ? `${prompt.value.trim()}\n\n${reviewPrompt}` : reviewPrompt;
  void nextTick(autosize);
  showNotice("Review comments added to composer. Press Send when ready.");
}
function closeNewSession() {
  newSession.value = null;
  if (compact.matches) closeDetail();
}
function onCreated(created: { key: string; prompt: string; images: string[]; attachmentNames: string[]; messageId: string }) {
  if (created.prompt.trim() || created.images.length || created.attachmentNames.length) {
    const msgId = created.messageId || newId();
    composer.optimistic.add({
      messageId: msgId,
      agentKey: created.key,
      text: created.prompt,
      images: created.images,
      attachmentNames: created.attachmentNames,
      baselineSeqEnd: -1,
    });
    composer.optimistic.markSent(created.key, msgId);
  }
  newSession.value = null;
  if (query.value) query.value = "";
  select(created.key);
}
const pendingSelection = computed(() => (!!selectedKey.value || !!selectedThread.value) && !active.value);
const pendingSelectionMessages = computed(() => (selectedKey.value ? composer.optimistic.list(selectedKey.value) : []));

const pageForeground = ref(!document.hidden && document.hasFocus());
function syncForeground(leaving = false) {
  pageForeground.value = !leaving && !document.hidden && document.hasFocus();
}
const onWindowFocus = () => syncForeground();
const onWindowBlur = () => syncForeground(true);
const viewingConversation = computed(
  () =>
    authenticated.value &&
    pageForeground.value &&
    tab.value === "chat" &&
    (!isCompact.value || detailOpen.value) &&
    !activeFile.value &&
    !terminalActive.value,
);

function sessionUnavailable(key: string) {
  // Wait for the current stream connection's agent sync, not a stale pre-pause generation.
  if (directoryState.value !== "live" || !directorySynced.value || agentDirectory.get(key)) return false;
  const state = hostStates.value.get(key.split(":", 1)[0]);
  return state === undefined || state === "connected";
}
let deferredSession: string | null = null;
watch([directoryState, directorySynced, agentDirectory.version, hostStates, selectedKey, tab], () => {
  const key = deferredSession;
  if (!key) return;
  if (key !== selectedKey.value || tab.value !== "chat" || agentDirectory.get(key)) deferredSession = null;
  else if (sessionUnavailable(key)) {
    deferredSession = null;
    selectedKey.value = null;
    pendingLink.value = null;
    error.value = "Session is no longer available.";
    if (compact.matches && detailOpen.value) closeDetail();
  }
});
function openSession(key: string, link: typeof pendingLink.value = null) {
  if (sessionUnavailable(key)) { error.value = "Session is no longer available."; return; }
  // A notification can arrive before the directory snapshot. Keep its exact key until then.
  deferredSession = agentDirectory.get(key) ? null : key;
  pendingLink.value = link;
  select(key);
  showConversation();
  if (compact.matches) panel.value = null;
}
function openKnownSession(key: string) {
  if (!agentDirectory.get(key)) { error.value = "Session is no longer available."; return; }
  openSession(key);
}
const navigation = useSessionNavigation(agentDirectory, () =>
  viewingConversation.value && !newSession.value ? active.value?.key ?? null : null, openKnownSession);
const pendingJump = shallowRef<{ key: string; seq: number; epoch: string } | null>(null);
async function openMatch(key: string, seq: number, epoch: string) {
  if (!agentDirectory.get(key)) { error.value = "Session is no longer available."; return; }
  pendingJump.value = { key, seq, epoch };
  openSession(key);
  await nextTick();
  void finishJump();
}
async function finishJump() {
  const jump = pendingJump.value;
  if (!jump || jump.key !== active.value?.key || readyKey.value !== jump.key || !conversation.value?.epoch()) return;
  pendingJump.value = null;
  await jumpSearch(jump.seq, jump.epoch);
}
function ready(key: string) {
  if (key !== active.value?.key) return;
  readyKey.value = key;
  void nextTick(finishJump);
}
watch(selectedKey, key => { if (key !== pendingJump.value?.key) pendingJump.value = null; });
async function reopenArchived(item: import("../shared/wire.ts").ArchivedWorkspaceSummary) {
  if (!item.workspaceId) return;
  const base = `/hosts/${encodeURIComponent(item.hostId)}/workspaces/${encodeURIComponent(item.workspaceId)}`;
  await action(async () => {
    const result = await api(`${base}/archived-agents/${encodeURIComponent(item.id)}/restore`, "POST", {}, 120_000);
    select(result.key);
  });
}

const {
  menu, renaming, openMenu, openHeaderMenu, renameThread, pinThread, markThreadUnread, markThreadRead, archiveThread, archiveThreads,
  archiveUndo, archiveNotice, undoArchive, dismissArchiveUndo,
  projectPinned, applyProjectPins, pinProject, projectMenu, projectSettings, settingsProject, openProjectMenu, removeProject,
} = useThreadActions({ api, action, directory, selectedThread, selectedKey, activeThread, readyKey, viewingConversation, hostLabels, closeDetail });

watch(menu, (m) => {
  if (m && !hostLabelDefs.value[m.thread.hostId]) void loadHostLabels(m.thread.hostId);
});

const visibleBot = computed(() => tab.value === "bot" && (!isCompact.value || detailOpen.value) ? botAgent.value : null);
let readSent = "";
watch(
  () => visibleBot.value
    ? (pageForeground.value && visibleBot.value.unread && botReady.value === visibleBot.value.key ? visibleBot.value : null)
    : (viewingConversation.value && active.value && active.value.unread && readyKey.value === active.value.key ? active.value : null),
  (a) => {
    if (!a) {
      if (!composing.value?.unread) readSent = "";
      return;
    }
    const marker = `${a.key}@${a.activityAt}`;
    if (readSent === marker) return;
    readSent = marker;
    void api(path(a) + "/read", "POST", {}).catch(() => (readSent = ""));
  },
);
let botThreadReadSent = "";
watch(
  () => visibleBot.value && pageForeground.value && bot.thread.value?.unread && botReady.value === visibleBot.value.key
    ? { workspaceId: bot.thread.value.workspaceId, activityAt: visibleBot.value.activityAt }
    : null,
  (t) => {
    if (!t) {
      if (!bot.thread.value?.unread) botThreadReadSent = "";
      return;
    }
    const marker = `${t.workspaceId}@${t.activityAt}`;
    if (botThreadReadSent === marker) return;
    botThreadReadSent = marker;
    void api(`/bot/threads/${encodeURIComponent(t.workspaceId)}/read`, "POST", {}).catch(() => (botThreadReadSent = ""));
  },
);

// Usage is read on login, visibility and panel open; no idle polling.
const usage = shallowRef<UsageReport | null>(null);
const usageLoading = ref(false);
let lastUsageAt = 0;
async function loadUsage(refresh = false, reportId?: string, hostIds?: string[]) {
  if (!authenticated.value || document.hidden) return;
  usageLoading.value = true;
  try {
    const query = new URLSearchParams();
    if (refresh) query.set("refresh", "1");
    if (reportId) {
      query.set("reportId", reportId);
      for (const id of hostIds ?? []) query.append("hostId", id);
    }
    const result = await api("/usage" + (query.size ? "?" + query : ""));
    if (!authenticated.value) return;
    usage.value = result;
    lastUsageAt = Date.now();
  } catch {
    // keep the last report
  } finally {
    usageLoading.value = false;
  }
}
const timelineVisible = computed(
  () => tab.value === "chat" && (!isCompact.value || detailOpen.value) && !activeFile.value && !terminalActive.value,
);
const chatPaneVisible = computed(
  () => timelineVisible.value || (tab.value === "chat" && (!isCompact.value || detailOpen.value) && panel.value === "subagents"),
);
const reloadPage = () => location.reload();

trackViewingPresence(() => {
  if (!authenticated.value) return null;
  return timelineVisible.value ? active.value?.key ?? null : visibleBot.value?.key ?? null;
}, () => authenticated.value);

if (history.state?.litepaseoDetail) history.replaceState(null, "");
void loadAuth();
const waiting = computed(() => {
  agentDirectory.version.value;
  return agentDirectory.waiting + (botSummary.value?.counts.needs_input ?? 0) - (botSummary.value?.dispatchedNeedsInput ?? 0);
});
watch(waiting, (count) => setBadge(count));
watch([waiting, instanceName], ([count, name]) => {
  const title = name ? `${name} · LitePaseo` : "LitePaseo";
  document.title = count ? `(${count}) ${title}` : title;
}, { immediate: true });
// The tab icon carries a status dot (Paseo's favicon states): needs you > working > unread.
const tabState = computed(() => {
  agentDirectory.version.value;
  if (waiting.value) return "attention";
  if (agentDirectory.allLaneSize("running") || botSummary.value?.counts.running) return "running";
  if (agentDirectory.allLaneSize("review") || botSummary.value?.counts.review) return "unread";
  return "";
});
watch(tabState, (state) => setFavicon(state), { immediate: true });
function onVisibilityChange() {
  syncForeground();
  if (!document.hidden && Date.now() - lastUsageAt >= 60_000) void loadUsage();
}
document.addEventListener("visibilitychange", onVisibilityChange);
window.addEventListener("focus", onWindowFocus);
window.addEventListener("blur", onWindowBlur);
window.addEventListener("pageshow", onWindowFocus);
window.addEventListener("pagehide", onWindowBlur);
onUnmounted(() => {
  compact.removeEventListener("change", onCompactChange);
  document.removeEventListener("visibilitychange", onVisibilityChange);
  window.removeEventListener("focus", onWindowFocus);
  window.removeEventListener("blur", onWindowBlur);
  window.removeEventListener("pageshow", onWindowFocus);
  window.removeEventListener("pagehide", onWindowBlur);
  window.removeEventListener("popstate", onPopState);
  window.removeEventListener("keydown", onGlobalKey);
  clearTimeout(searchTimer);
});
</script>

<template>
  <LoginPage v-if="!authenticated" :auth-info="authInfo" :instance-label="instanceLabel" :busy="busy" :error="error" @login="login" />

  <div
    v-else
    class="shell"
    :class="{ 'detail-open': detailOpen, 'is-resizing': resizing }"
    :style="{ '--sidebar-w': sidebarWidth + 'px' }"
  >
    <Sidebar
      ref="sidebar"
      v-model:query="query"
      v-model:list-mode="listMode"
      v-model:hide-done="hideDone"
      :preview-agent="previewAgent"
      v-model:host-filter="hostFilter"
      v-model:label-filter="labelFilter"
      :hosts="hosts"
      :store="directory"
      :counts="counts"
      :host-labels="hostLabels"
      :host-states="hostStates"
      :label-colors="hostLabelColors"
      :queues="queueSummary"
      :selected-thread="selectedThread"
      :usage="usage"
      :usage-loading="usageLoading"
      :directory-state="directoryState"
      :mode="mode"
      @switch-mode="switchMode"
      :tab="tab"
      :bot-summary="botSummary"
      @select="selectThread"
      @read="markThreadRead"
      @new="startNew"
      @menu="openMenu"
      @project-menu="openProjectMenu"
      @open-tab="openTab"
      @refresh-usage="(reportId, hostIds) => loadUsage(true, reportId, hostIds)"
      @open-usage="loadUsage()"
      @open-command-center="commandCenterOpen = true"
      @add-project="addProjectOpen = true"
      @open-archived="archivedOpen = true"
      @open-import-session="importSessionOpen = true"
      @archive-thread="archiveThread"
      @archive-threads="archiveThreads"
    >
      <template #bot-sidebar>
        <BotThreadList ref="botThreadList" :session="bot" :api="api" :action="action" :busy="busy"
          @select="openBot" @new="createBotThread" @settings="openBotSettings" @schedules="openBotSchedules"
          @show-list="isCompact && detailOpen && closeDetail()" @error="error = $event" />
      </template>
      <div
        class="sidebar-resize"
        :class="{ 'is-dragging': resizing }"
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize sidebar"
        :aria-valuenow="sidebarWidth"
        :aria-valuemin="sidebarBounds.min"
        :aria-valuemax="sidebarBounds.max"
        tabindex="0"
        title="Drag to resize · double-click to reset"
        @pointerdown="startResize"
        @dblclick="setSidebarWidth(sidebarBounds.initial)"
        @keydown.left.prevent="setSidebarWidth(sidebarWidth - 16)"
        @keydown.right.prevent="setSidebarWidth(sidebarWidth + 16)"
      ></div>
    </Sidebar>

    <main class="main">
      <div v-if="serverVersion && serverVersion !== WEB_VERSION" class="toast update-toast" role="status">
        <Icon name="refresh" :size="15" /><span>LitePaseo {{ serverVersion }} is installed. Reload to use it.</span
        ><button class="btn btn-sm" @click="reloadPage">Reload</button>
      </div>
      <Teleport to="body" :disabled="!isCompact || detailOpen">
        <div v-if="error" class="toast" role="alert">
          <Icon name="alert" :size="15" /><span>{{ error }}</span
          ><button class="icon-btn" aria-label="Dismiss" @click="error = ''">
            <Icon name="close" :size="14" />
          </button>
        </div>
      </Teleport>

      <Settings
        v-if="tab === 'settings'"
        :request="api"
        :hosts="hosts"
        @open-hosts="settingsHost = null; setTab('hosts')"
        @open-host-settings="(host) => { settingsHost = hosts.find(h => h.id === host.id) ?? null; setTab('hosts'); }"
        :instance-name="instanceName"
        @instance-changed="(name) => instanceName = name"
        :totp-enabled="!!authInfo?.totp"
        @back="closeDetail"
        @signed-out="signOut('user')"
        @totp-changed="(on) => authInfo && (authInfo.totp = on)"
        @dictation-changed="(on) => (dictationReady = on)"
        :on-suggestions-changed="applySuggestionsState"
      />

      <!-- Hosts -->
      <HostSettings v-else-if="tab === 'hosts' && settingsHost" :key="settingsHost.id" :host="settingsHost" :api="api" @back="settingsHost = null" />
      <HostsPage v-else-if="tab === 'hosts'" :hosts="hosts" :api="api" :action="action" :busy="busy" @back="closeDetail" @settings="(h) => (settingsHost = h)" />

      <SchedulesPage v-else-if="tab === 'schedules'" :hosts="hosts" :api="api" @back="closeDetail" @open-agent="select" />

      <BotPage
        v-else-if="tab === 'bot'"
        ref="botPage" :session="bot" :api="api" :action="action" :busy="busy" :hosts="hosts"
        :is-compact="isCompact" :visible="!isCompact || detailOpen" :suggestions-ready="suggestionsReady" :composer="composer"
        :board="board" :board-actions="boardActions" :agent-store="agentDirectory" :workspace-store="directory" :host-labels="hostLabels"
        :on-add-to-chat="addTimelineTextToChat" :on-send-to-chat="sendTimelineTextToChat"
        @select="openBot" @new="createBotThread" @toggle-panel="toggleBotPanel" @back="backFromBot" @open-tasks="openTab('board')"
        @open="openKnownSession" @view="botAgent = $event" @ready="botReady = $event" @timeline-click="onTimelineClick"
        @error="error = $event" @unauthorized="signOut('ended')" @rename-agent="renamingAgent = $event"
        @close-agent="closeAgent" @agent-menu="openAgentTabMenu"
      />

      <!-- Tasks -->
      <TasksPage
        v-else-if="tab === 'board'"
        :board="board"
        :board-actions="boardActions"
        :bot-enabled="!!botSummary?.enabled"
        :bot-threads="bot.threads.value"
        :bot-threads-loaded="!!bot.state.value"
        :bot-agents="bot.agents.value"
        :bot-waiting-dispatches="bot.waitingDispatches.value"
        @open-bot="openCardBot"
        @start-in-bot="startInBot"
        :store="agentDirectory"
        :workspace-store="directory"
        :active="active"
        :host-labels="hostLabels"
        :action="action"
        :busy="busy"
        @back="closeDetail"
        @open="select"
      />

      <!-- Conversation -->
      <div v-else-if="active" class="chat-split" :style="{ '--panel-w': panelWidth + 'px' }">
      <section class="chat">
        <ChatHeader
          :agent="active"
          :thread="activeThread"
          :origin="dispatchOrigin"
          @open-bot="openBot"
          :host-label="hostLabels.get(active.hostId)"
          :show-host="hosts.length > 1"
          :parent="parentAgent"
          :subagents="subagentSummary"
          :agents="threadAgents"
          :selected-key="selectedKey"
          :tabs="tabs"
          :api="api"
          @back="closeDetail"
          @select="select"
          @select-agent="(key) => (selectedKey = key)"
          @recent="startRecent = true; commandCenterOpen = true"
          @rename-agent="(a) => (renamingAgent = a)"
          @agent-menu="openAgentTabMenu"
          @close-agent="closeAgent"
          @subagents="openedSubagent = null; togglePanel('subagents')"
          @menu="openHeaderMenu"
          @new-agent="startNewAgentInWorkspace"
        />
        <TerminalPanel
          v-if="terminalOpen"
          v-show="terminalActive"
          :key="'t:' + active.hostId + ':' + workspaceCwd"
          :host-id="active.hostId" :cwd="workspaceCwd" :api="api"
          :visible="terminalActive"
        />
        <FileViewer
          @click="onTimelineClick"
          v-if="activeFile"
          :key="active.hostId + ':' + workspaceCwd + ':' + activeFile"
          :host-id="active.hostId"
          :cwd="workspaceCwd"
          :path="activeFile"
          :api="api"
          :session="active.key"
          :jump="activeJump"
          :view="fileViews.get(fileViewKey(tabOwner, activeFile))"
          :view-key="fileViewKey(tabOwner, activeFile)"
          @view="saveFileView"
          @resolve="resolveFile"
          @open="openFile"
          @reveal="revealDirectory"
        />

        <!-- Recently opened conversations stay rendered (out of view they are inert): switching back is instant. -->
        <KeepAlive :max="CACHED_CONVERSATIONS">
          <ConversationView
            v-show="!activeFile && !terminalActive"
            ref="conversation"
            :key="active.key"
            :agent="active"
            :pane-active="chatPaneVisible"
            :timeline-visible="timelineVisible"
            :api="api"
            :context="timelineContext"
            :host-label="hostLabels.get(active.hostId) ?? ''"
            :settled="markdownSettled"
            :footer-model="footerModel"
            :suggestions-ready="suggestionsReady"
            :optimistic="composer.optimistic"
            :on-add-to-chat="addTimelineTextToChat"
            :on-send-to-chat="sendTimelineTextToChat"
            @error="(message) => (error = message)"
            @subagents="(key, list) => key === active?.key && (providerSubagents = list)"
            @background-work="(key, list) => key === active?.key && (backgroundWork = list)"
            @context-compacted="(key, value) => key === active?.key && (contextCompacted = value)"
            @ready="ready"
            @timeline-click="onTimelineClick"
            @unauthorized="signOut('ended')"
          />
        </KeepAlive>

        <ComposerDock
          ref="composerDock"
          v-show="!activeFile && !terminalActive"
          :composer="composer"
          :agent="active"
          :api="api"
          :has-gen-ui="() => conversation?.hasGenUiHistory() ?? false"
          :busy="busy"
          :host-connected="hostStates.get(active.hostId) === 'connected'"
          :background-work="backgroundWork"
          :context-compacted="contextCompacted"
          @model="({ agentKey, modelId, label }) => (footerModel = { key: agentKey, modelId, label })"
          @unauthorized="signOut('ended')"
        />
      </section>
      <SidePanel
        v-if="panel"
        v-model:panel="panel"
        v-model:opened="openedSubagent"
        :agent="active"
        :cwd="workspaceCwd"
        :api="api"
        :agents="delegatedAgents"
        :subagents="providerSubagents"
        :has-subagents="!!subagentSummary"
        :active-path="activeFile"
        :reveal="reveal?.owner === tabOwner ? reveal : null"
        @close="panel = null"
        @jump="jumpSearch"
        @select="select"
        @open="openFile"
        @send-review="sendReviewToAgent"
      >
        <div
          class="panel-resize"
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize panel"
          :aria-valuenow="panelWidth"
          :aria-valuemin="panelBounds.min"
          :aria-valuemax="panelBounds.max"
          tabindex="0"
          title="Drag to resize · double-click to reset"
          @pointerdown="startPanelResize"
          @dblclick="setPanelWidth(panelBounds.initial)"
          @keydown.left.prevent="setPanelWidth(panelWidth + 16)"
          @keydown.right.prevent="setPanelWidth(panelWidth - 16)"
        ></div>
      </SidePanel>
      </div>

      <!-- New session (draft conversation) -->
      <NewSession
        v-else-if="tab === 'chat' && newSession"
        ref="newSessionRef"
        :key="(newSession.hostId ?? '') + '\n' + (newSession.workspaceId ?? newSession.project?.key ?? newSession.cwd ?? '')"
        :hosts="hosts"
        :initial-host-id="newSession.hostId"
        :initial-cwd="newSession.cwd"
        :initial-project="newSession.project"
        :workspace-id="newSession.workspaceId ?? null"
        :workspace-name="newSession.workspaceName ?? null"
        :fork-context="newSession.forkContext ?? null"
        :initial-profile-id="newSession.profileId ?? null"
        :dictation-ready="dictationReady"
        :request="api"
        @host-change="(hid) => (draftHostId = hid)"
        @close="draftHostId = null; closeNewSession()"
        @created="onCreated"
      />

      <section v-else-if="tab === 'chat' && pendingSelection && pendingSelectionMessages.length" class="chat">
        <div class="timeline-wrap">
          <div class="timeline">
            <div class="timeline-inner">
              <div v-for="m in pendingSelectionMessages" :key="'opt:' + m.messageId" class="row row-user row-optimistic" :class="{ 'is-sending': m.status === 'sending' }">
                <div class="bubble" tabindex="-1">
                  <div v-if="m.images.length" class="user-images">
                    <img v-for="(url, index) in m.images" :key="url" :src="url" :alt="`Attached image ${index + 1}`" />
                  </div>
                  <div v-if="m.attachmentNames.length" class="optimistic-files">
                    <span v-for="(name, index) in m.attachmentNames" :key="index" class="optimistic-file">
                      <Icon name="file" :size="12" />{{ name }}
                    </span>
                  </div>{{ m.text }}
                </div>
                <div class="user-actions user-actions-status">
                  <span class="user-time">{{ m.status === "sending" ? "Sending…" : "Sent" }}</span>
                </div>
              </div>
              <div class="timeline-working" role="status" aria-label="Starting session">
                <span class="spinner spinner-ticked"></span>
                <span>Starting session…</span>
              </div>
            </div>
          </div>
        </div>
      </section>

      <section v-else-if="tab === 'chat' && pendingSelection" class="empty">
        <button class="icon-btn back" aria-label="Back to sessions" @click="closeDetail"><Icon name="back" :size="18" /></button>
        <span class="spinner"></span>
        <p>Starting session…</p>
      </section>

      <section v-else class="empty">
        <div class="empty-mark"><Icon name="chat" :size="26" /></div>
        <h2>{{ sessionCount ? "Pick a session" : "Connect your first host" }}</h2>
        <p>
          {{
            sessionCount
              ? hostFilter
                ? `${viewSize} sessions in ${projectCount} projects on ${hostLabels.get(hostFilter) ?? "this host"}.`
                : `${sessionCount} sessions in ${projectCount} projects across ${hosts.length} hosts.`
              : "Add a Paseo daemon and its agents show up here, live."
          }}
        </p>
        <button v-if="!hosts.length" class="btn btn-primary" @click="openTab('hosts')">Add a host</button>
        <button v-else class="btn btn-primary" @click="startNew()"><Icon name="plus" :size="15" />New session</button>
      </section>
    </main>
    <ThreadMenu
      v-if="menu"
      :key="`${menu.thread.key}:${menu.x}:${menu.y}`"
      :thread="menu.thread"
      :host-labels="hostLabelDefs[menu.thread.hostId]"
      :preview-agent="isCompact ? previewAgent(menu.thread.key) : undefined"
      :can-reopen="hosts.some(h => h.id === menu?.thread.hostId && h.archivedAgentsFilter)"
      @archived-agents="t => { agentArchive = { hostId: t.hostId, workspaceId: t.id }; }"
      :agent="menu.fromHeader ? active : null"
      :x="menu.x"
      :y="menu.y"
      @close="menu = null"
      @rename="(t) => (renaming = t)"
      @rename-agent="(a) => (renamingAgent = a)"
      @pin="pinThread"
      @unread="markThreadUnread"
      @read="markThreadRead"
      @mark="markThread"
      @fork="forkThread"
      @select-multiple="(t) => sidebar?.enterSelect(t)"
      @archive="archiveThread"
    />
    <ProjectMenu
      v-if="projectMenu"
      :name="projectMenu.project.name"
      :pinned="projectPinned(projectMenu.project)"
      @pin="pinProject(projectMenu!.project)"
      :host="hostLabels.get(projectMenu.project.hostId) ?? 'Unknown host'"
      :x="projectMenu.x"
      :y="projectMenu.y"
      @close="projectMenu = null"
      @settings="projectSettings = projectMenu!.project"
      @remove="removeProject(projectMenu!.project)"
    />
    <ProjectSettings
      v-if="projectSettings"
      :host-id="projectSettings.hostId"
      :host-label="hostLabels.get(projectSettings.hostId) ?? 'Unknown host'"
      :project="settingsProject!"
      :root-path="projectSettings.rootPath"
      :custom-icons="!!hosts.find((h) => h.id === projectSettings!.hostId)?.customIcons"
      :request="api"
      @close="projectSettings = null"
    />
    <AgentTabMenu
      v-if="agentTabMenu"
      :agent="agentTabMenu.agent"
      :can-close="(tab === 'bot' ? botPage?.agentCount ?? 0 : threadAgents.length) > 1"
      :x="agentTabMenu.x"
      :y="agentTabMenu.y"
      @close="agentTabMenu = null"
      @rename="(a) => (renamingAgent = a)"
      @close-agent="closeAgent"
    />
    <ImagePreview v-if="lightbox" :on-add-to-chat="composing ? quoteImage : undefined" v-model:index="lightbox.index" :images="lightbox.images" @close="lightbox = null" />
    <RenameThread v-if="renaming" :thread="renaming" :busy="busy" @close="renaming = null" @save="renameThread" />
    <RenameAgent v-if="renamingAgent" :agent="renamingAgent" :busy="busy" @close="renamingAgent = null" @save="renameAgent" />
    <div v-if="navigation.choices.value.length" class="overlay cc-overlay" @mousedown.self="navigation.cancel()">
      <section class="sheet cc-sheet" style="overflow-y: auto" role="listbox" aria-label="Recent sessions">
        <div v-for="a in navigation.choices.value" :key="a.key" role="option" class="cc-item"
          :class="{ active: navigation.selected.value === a.key }" :aria-selected="navigation.selected.value === a.key">
          <span class="cc-item-body"><span class="cc-item-title">{{ a.title || a.project }}</span>
          <span class="cc-item-sub">{{ hostLabels.get(a.hostId) }} · {{ a.project }} · {{ a.provider }}</span></span>
          <span class="cc-badge">{{ a.state.replace('_', ' ') }}</span>
        </div>
      </section>
    </div>
    <CommandCenter
      v-if="commandCenterOpen"
      :workspaces="allWorkspaces"
      :agents="allAgents"
      :recent="navigation.recent.value"
      :start-recent="startRecent"
      :picker="commandPicker"
      @select-agent="openKnownSession"
      @jump="openMatch"
      @reopen="reopenArchived"
      :hosts="hosts"
      :active-agent="active"
      :actions="commandActions"
      :api="api"
      @close="commandCenterOpen = false"
      @select-workspace="selectThread"
      @open-file="openFile"
      @restore-archived="restoreArchivedWorkspace"
    />
    <ArchivedWorkspaces
      v-if="archivedOpen || agentArchive"
      :scope="agentArchive"
      @reopened="key => { agentArchive = undefined; select(key); }"
      :hosts="hosts"
      :api="api"
      @close="archivedOpen = false; agentArchive = undefined"
    />
    <AddProjectDialog
      v-if="addProjectOpen"
      :hosts="hosts"
      :initial-host-id="hostFilter ?? active?.hostId ?? null"
      :api="api"
      @close="addProjectOpen = false"
    />
    <ImportSessionDialog
      v-if="importSessionOpen"
      :hosts="hosts"
      :initial-host-id="hostFilter ?? active?.hostId ?? null"
      :api="api"
      @close="importSessionOpen = false"
      @imported="(key) => select(key)"
    />
    <div v-if="archiveNotice" class="toast" role="status" aria-live="polite">
      <span>{{ archiveNotice }}</span>
      <button type="button" class="icon-btn" aria-label="Dismiss archive notice" @click="archiveNotice = ''"><Icon name="close" :size="13" /></button>
    </div>
    <div v-if="titleNotice" class="undo-toast" role="status" aria-live="polite">
      <span>{{ titleNotice.text }}</span>
      <button v-if="titleNotice.undo" type="button" class="btn btn-sm btn-primary" :disabled="busy" @click="titleNotice.undo">Undo</button>
      <button v-if="!titleNotice.pending" type="button" class="icon-btn" aria-label="Dismiss" @click="clearTitle"><Icon name="close" :size="13" /></button>
    </div>
    <div v-else-if="archiveUndo?.length" class="undo-toast" role="status" aria-live="polite">
      <span>{{ archiveUndo.length === 1 ? `Archived “${archiveUndo[0]!.name}”` : `Archived ${archiveUndo.length} workspaces` }}</span>
      <button type="button" class="btn btn-sm btn-primary" @click="undoArchive">Undo</button>
      <button type="button" class="icon-btn" aria-label="Dismiss" @click="dismissArchiveUndo"><Icon name="close" :size="13" /></button>
    </div>
  </div>
  <ConfirmDialog v-if="confirmRequest" :key="confirmRequest.id" :request="confirmRequest" />
</template>
