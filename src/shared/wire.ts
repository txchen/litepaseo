import type { PluginScorecardGlance, PluginHealth, PluginReview, PluginRevision, PluginActionLink, ResolvedPluginFundingLink } from "@getpaseo/protocol/plugin-registry";
export type { TunnelProviderInfo } from "@getpaseo/protocol/tunnels";
export type ConnectedClientInfo = Pick<import("@getpaseo/protocol/daemon-clients").DaemonSessionSummary, "sessionId" | "isCurrentSession" | "name" | "platform" | "clientType" | "appVersion" | "transport" | "permissions" | "connectedAt" | "socketCount">;

export interface Permission {
  id: string;
  title?: string;
  name: string;
  kind: string;
  input?: unknown;
  actions?: { id: string; label?: string }[];
}

/**
 * Where an agent stands from the user's side, per Paseo's own `deriveAgentStateBucket`:
 * needs_input (a permission or question), running, waiting (background work), failed, unread (a finished turn not yet
 * looked at), done. `initializing` counts as running: work in flight, not a finished task.
 */
export type AgentState = "needs_input" | "running" | "waiting" | "failed" | "unread" | "done";
export const AGENT_STATE_PRIORITY: Record<AgentState, number> = {
  needs_input: 0,
  failed: 1,
  running: 2,
  waiting: 3,
  unread: 4,
  done: 5,
};
export type Lane = "needs_input" | "running" | "review" | "done";
export const LANES: Lane[] = ["needs_input", "running", "review", "done"];
export const laneOf = (state: AgentState): Lane =>
  state === "failed" || state === "unread" ? "review" : state === "waiting" ? "running" : state;

export interface AgentMetric {
  label: string;
  value: string;
  tone?: "default" | "ok" | "warning" | "danger";
}

export interface AgentSummary {
  key: string;
  hostId: string;
  id: string;
  workspaceId: string | null;
  title: string | null;
  status: string;
  turnActive?: boolean;
  provider: string;
  /** Delivery options verified for the Paseo adapter; missing means no verified steering. */
  deliveryModes?: MessageDeliveryMode[];
  cwd: string;
  /** Display name of the daemon's project placement (falls back to the cwd folder). */
  project: string;
  projectKey: string | null;
  /** Milliseconds: when the session's latest turn ended (held while a turn runs). Sort key. */
  activityAt: number;
  /** Milliseconds (daemon clock): when the running turn started; null when idle or unknown. */
  turnStartedAt?: number | null;
  model?: string | null;
  thinking?: string | null;
  modeId?: string | null;
  /** Context window use from the latest turn (tokens), when the provider reports it. */
  contextUsed?: number | null;
  contextMax?: number | null;
  sessionMetrics?: AgentMetric[];
  /** Needs the user's input: a pending permission or question (drives push and the badge). */
  attention: boolean;
  state: AgentState;
  /** A settled turn the user has not looked at yet (Paseo's requiresAttention). */
  unread: boolean;
  lastError: string | null;
  pendingPermissions: Permission[];
  rewind?: RewindMode[];
  /** Delegating parent agent; `parentServerId` is set when delegated across hosts. */
  parentAgentId?: string;
  parentServerId?: string;
  delegatedContext?: string;
  waitingOn?: number;
}

export type MessageDeliveryMode = "queue" | "steer" | "interrupt";

/** Rewind the conversation, the tracked files, or both, to just before a user message. */
export type RewindMode = "conversation" | "files" | "both";

export interface PromptMarker {
  seq: number;
  preview: string;
}
export interface PromptIndex {
  epoch: string;
  prompts: PromptMarker[];
}

export const midSentence = (text: string) =>
  /^[A-Z][a-z]/.test(text) ? text[0].toLowerCase() + text.slice(1) : text;

export interface WorkspaceSummary {
  key: string;
  hostId: string;
  id: string;
  /** Display name: the user's title if set, else derived from branch or directory. */
  name: string;
  /** The raw user title (null when the name is derived), for rename prefill and reset. */
  title: string | null;
  project: string;
  projectKey: string | null;
  projectId: string;
  /** The user's name override for the project (null: the name is derived). */
  projectCustomName: string | null;
  /** Identifies a custom project icon; null while the icon is automatic. */
  projectIconRevision: string | null;
  rootPath: string;
  directory: string;
  kind: string;
  branch: string | null;
  pullRequest?: { number?: number; state: string; checksStatus?: string };
  /** Milliseconds; 0 when not pinned. */
  pinnedAt: number;
  activityAt: number;
  state: AgentState;
  attention: boolean;
  unread: boolean;
  labels?: string[];
  diffStat?: { additions: number; deletions: number } | null;
}

/** A project with zero active workspaces, kept in the sidebar after its last thread is archived. */
export interface EmptyProjectSummary {
  key: string;
  hostId: string;
  projectId: string;
  projectKey: string | null;
  name: string;
  customName: string | null;
  iconRevision: string | null;
  rootPath: string;
  kind: string;
}

export interface HostDiagnostic {
  lastConnectedAt?: string;
  nextRetryAt?: string;
  attempt?: number;
  error?: { code: string; message: string };
}
export interface SlowOpenDiagnostic {
  time: string;
  event: "timeline_slow" | "timeline_slow_client";
  hostId: string;
  agentId: string;
  subagentId?: string;
  totalMs: number | null;
  fetchMs?: number | null;
  subscribeMs?: number | null;
  connectedMs?: number | null;
  firstByteMs?: number | null;
  rowsMs?: number | null;
  renderMs?: number | null;
  via?: "latest" | "stream";
  kind?: "view" | "join";
  connectionAtStart?: string | null;
  protocol?: string | null;
  encoding?: string | null;
  maxGapMs?: number;
  maxGapEndMs?: number | null;
  chunks?: number;
  characters?: number;
  lastChunkMs?: number | null;
  attempts?: number;
  failures?: number;
  hidden?: boolean;
  engine?: string;
  os?: string;
  standalone?: boolean;
  pageAgeMs?: number | null;
  backgroundMs?: number | null;
  visibleForMs?: number | null;
  version?: string;
}
export interface DiagnosticsHostSummary {
  id: string;
  label: string;
  state: string;
  version: string | null;
  diagnostic?: HostDiagnostic;
}
export interface DiagnosticsReport {
  generatedAt: string;
  version: string;
  uptimeSeconds: number;
  hosts: DiagnosticsHostSummary[];
  streams: {
    directory: number;
    timelineViews: number;
    watchedTimelines: number;
    timelineWatchers: number;
    loadingTimelines: number;
    failedTimelines: number;
  };
  slowOpens: SlowOpenDiagnostic[];
}
export interface HostState {
  serverId?: string;
  toolPolicyEvaluation?: boolean;
  archivedAgentsFilter?: boolean;
  daemonPasswordManagement?: boolean;
  version?: string | null;
  id: string;
  label: string;
  state: string;
  diagnostic?: HostDiagnostic;
  customIcons?: boolean;
  /** The daemon runs on this server's machine, so images Paseo saved outside the workspace load. */
  local?: boolean;
}

export interface Change<T> {
  key: string;
  value: T | null;
}

export const DEFAULT_BOT_AUTO_COMPACT_TOKENS = 160_000;
export const MIN_BOT_AUTO_COMPACT_TOKENS = 40_000;
export const MAX_BOT_AUTO_COMPACT_TOKENS = 1_000_000;
export const BOT_AUTO_COMPACT_MESSAGE_PREFIX = "lp-autocompact:";
export const BOT_SCHEDULE_MESSAGE_PREFIX = "lp-schedule:";

export function effectiveBotAutoCompactThreshold(
  configured: number | null | undefined,
  contextMax: number | null | undefined,
): number | null {
  if (configured === null || configured === 0) return null;
  const cap = configured ?? DEFAULT_BOT_AUTO_COMPACT_TOKENS;
  if (!Number.isFinite(cap) || cap <= 0) return null;
  return contextMax && contextMax > 0 ? Math.min(cap, Math.floor(contextMax * 0.72)) : cap;
}

export interface BotLaunch {
  provider: string;
  model: string;
  thinkingOptionId?: string;
  modeId?: string;
  providerOptions?: Record<string, unknown>;
  enableGenUi?: boolean;
  /** Token ceiling for automatic idle Bot compaction. Undefined uses the default (160k); null disables it. */
  autoCompactTokens?: number | null;
}
export interface BotConfig extends BotLaunch {
  enabled: boolean;
  configGeneration: number;
  hostId: string;
  botCwd: string;
  projectId?: string;
}
export interface BotFolder {
  id: string;
  hostId: string;
  name: string;
  sortOrder: number;
  createdAt: number;
  updatedAt: number;
}
export interface BotThread {
  /** Live Paseo workspace metadata, not persisted in bot_threads. */
  labels?: string[];
  unread?: boolean;
  scheduleId?: string | null;
  folderId?: string | null;
  workspaceId: string;
  hostId: string;
  title: string;
  pinned: boolean;
  createdAt: number;
  updatedAt: number;
  archivedAt: number | null;
  deletedAt: number | null;
}
export interface BotSchedule {
  running?: boolean;
  id: string;
  name: string;
  cron: string;
  timezone: string;
  prompt: string;
  targetMode: "dedicated" | "thread" | "new";
  targetWorkspaceId: string | null;
  provider: string | null;
  model: string | null;
  thinkingOptionId: string | null;
  modeId: string | null;
  maxRuns: number | null;
  runCount: number;
  expiresAt: number | null;
  status: "active" | "paused" | "completed";
  pauseReason: string | null;
  lastRunAt: number | null;
  nextRunAt: number | null;
  createdAt: number;
  updatedAt: number;
}
export interface BotScheduleRun {
  id: string;
  scheduleId: string;
  scheduledFor: number | null;
  botWorkspaceId: string | null;
  botAgentId: string | null;
  messageId: string | null;
  outcome: "running" | "completed" | "skipped_offline" | "skipped_running" | "failed" | "uncertain";
  error: string | null;
  startedAt: number;
  endedAt: number | null;
}
export interface BotThreadScheduleRun {
  id: string;
  scheduleId: string;
  scheduleName: string;
  cron: string;
  messageId: string;
  outcome: BotScheduleRun["outcome"];
  scheduledFor: number | null;
  startedAt: number;
  endedAt: number | null;
}
export interface BotCompactionRecord {
  messageId: string;
  agentId: string;
  contextBefore: number;
  contextMax: number | null;
  threshold: number;
  contextAfter: number | null;
  startedAt: number;
  completedAt: number | null;
}
export function scheduleAlert(s: BotSchedule) {
  if (s.status !== "paused") return null;
  switch (s.pauseReason) {
    case "target_thread_removed": return `${s.name} paused: target thread removed. Choose another thread.`;
    case "restored_from_backup": return `${s.name} paused after restore. Confirm the old instance is inactive before resuming.`;
    case "bot_host_removed": return `${s.name} paused: Bot host removed. Review the target before resuming.`;
    default: return null;
  }
}
export interface DispatchAttempt {
  id: string;
  botHostId: string;
  botWorkspaceId: string;
  botAgentId: string;
  targetHostId: string;
  targetProject: string;
  targetWorkspaceId: string;
  targetAgentId: string;
  title: string;
  triggerMessageId: string | null;
  baselineActivityAt: number;
  notifyOnFinish: boolean;
  outcome: "queued" | "running" | "completed" | "failed" | "archived" | "host_removed" | "detached" | "uncertain";
  callbackStatus: "none" | "pending" | "delivered" | "uncertain" | "detached";
  createdAt: number;
  settledAt: number | null;
  lastError: string | null;
}
export type CheckInReason = "needs_input" | "error" | "context_high" | "stalled" | "offline" | "periodic";
export interface BotDispatch extends DispatchAttempt {
  hostLabel: string;
  platform: string | null;
  connected: boolean;
  state?: AgentState;
  workspaceTitle?: string;
  branch?: string | null;
  diffStat?: WorkspaceSummary["diffStat"];
  pullRequest?: WorkspaceSummary["pullRequest"];
  lastHealthyCheckAt?: number | null;
}
export interface DispatchSnapshot {
  dispatchId: string;
  targetHostId: string;
  targetHostLabel: string;
  targetPlatform: string | null;
  targetProject: string;
  targetWorkspaceId: string;
  targetAgentId: string;
  title: string;
  outcome: DispatchAttempt["outcome"];
  branch: string | null;
  diffStat: NonNullable<WorkspaceSummary["diffStat"]> | null;
  pr: WorkspaceSummary["pullRequest"] | null;
  elapsedMs: number;
  checkInReason?: CheckInReason;
  /** Untrusted worker text; omitted from the initial card lookup. */
  reportExcerpt?: string;
}
export interface BotDispatchEvent {
  id: string;
  botId: string;
  botHostId: string;
  botWorkspaceId: string;
  botAgentId: string;
  kind: "update" | "check_in";
  messageId: string;
  createdAt: number;
  attempts: DispatchSnapshot[];
}
export interface BotSummary {
  type: "bot-summary";
  enabled: boolean;
  counts: Record<"needs_input" | "running" | "review", number>;
  alerts: string[];
  dispatchedNeedsInput: number;
}
export interface BotState {
  config: BotConfig | null;
  hosts: { id: string; label: string; problem: string | null }[];
}
export type BotMessage =
  | { type: "state"; state: BotState }
  | { type: "agents"; generation: string; seq: number; snapshot?: AgentSummary[]; changes?: Change<AgentSummary>[] }
  | { type: "schedules"; generation: string; seq: number; snapshot?: BotSchedule[]; changes?: Change<BotSchedule>[] }
  | { type: "dispatches"; generation: string; seq: number; snapshot?: BotDispatch[]; changes?: Change<BotDispatch>[] }
  | { type: "folders"; generation: string; seq: number; snapshot?: BotFolder[]; changes?: Change<BotFolder>[] }
  | { type: "threads"; generation: string; seq: number; snapshot?: BotThread[]; changes?: Change<BotThread>[] };

export type DirectoryMessage =
  | BotSummary
  | { type: "board"; board: Board }
  | { type: "project-pins"; pins: Record<string, number> }
  | { type: "queue-summary"; version: number; summary: Record<string, { count: number; paused: boolean }> }
  | { type: "snapshot"; generation: string; seq: number; agents: AgentSummary[] }
  | { type: "changes"; generation: string; seq: number; changes: Change<AgentSummary>[] }
  | { type: "workspaces-snapshot"; generation: string; seq: number; workspaces: WorkspaceSummary[] }
  | { type: "workspaces-changes"; generation: string; seq: number; changes: Change<WorkspaceSummary>[] }
  | { type: "empty-projects-snapshot"; generation: string; seq: number; projects: EmptyProjectSummary[] }
  | { type: "empty-projects-changes"; generation: string; seq: number; changes: Change<EmptyProjectSummary>[] }
  /** `version`: the server's LitePaseo version; a page built for another one offers a reload. */
  | { type: "hosts"; hosts: HostState[]; instanceName?: string; version?: string };

export interface TimelineCursor {
  epoch: string;
  seq: number;
}

export interface TimelineItem {
  type: string;
  /** Daemon uploads from any Paseo client; the BFF turns verified references into imageUrls. */
  images?: unknown[];
  imageUrls?: string[];
  text?: string;
  message?: string;
  [key: string]: unknown;
}

export interface TimelineRow {
  seqStart: number;
  seqEnd: number;
  timestamp: string;
  provider: string;
  turnId?: string;
  item: TimelineItem;
  /** Per-turn timing, token, cache, and cost metrics attached to the turn's final row. */
  turnMetrics?: AgentMetric[];
}

export type TimelineOp =
  | {
      type: "reset";
      epoch: string;
      /** Unique server view instance id so recreated views never collide on revision 1. */
      view?: string;
      rows: TimelineRow[];
      hasOlder: boolean;
      startCursor: TimelineCursor | null;
      seq?: number;
    }
  | { type: "upsert"; row: TimelineRow; seq?: number }
  | { type: "append"; seqStart: number; seqEnd: number; timestamp: string; text: string }
  | { type: "error"; message: string };

/** A conversation as it is now (GET …/timeline/latest): the reset its stream would send. */
export type TimelineSnapshot = Extract<TimelineOp, { type: "reset" }>;

export interface TimelineMessage {
  type: "ops";
  ops: TimelineOp[];
}

export interface ProviderSubagent {
  id: string;
  parentSubagentId: string | null;
  provider: string;
  title: string | null;
  description: string | null;
  subtitle: string | null;
  status: "running" | "completed" | "failed" | "canceled";
  createdAt: string;
  updatedAt: string;
  toolCallId: string | null;
}

/** The agent's provider subagents, oldest first; sent whenever the list changes. */
export interface SubagentsMessage {
  type: "subagents";
  subagents: ProviderSubagent[];
}

export interface AgentBackgroundWorkItem {
  id: string;
  kind: string;
  description: string | null;
  command?: string;
  startedAt: string;
  canStop?: boolean;
  stopToken?: string;
}

export interface BackgroundWorkMessage {
  type: "background-work";
  items: AgentBackgroundWorkItem[];
}

export type TimelineStreamMessage = TimelineMessage | SubagentsMessage | BackgroundWorkMessage;

export interface SlashCommandOption {
  name: string;
  description: string;
  argumentHint: string;
  kind: "command" | "skill";
}

export interface ArchivedWorkspaceSummary {
  hostId: string;
  id: string;
  workspaceId: string | null;
  name: string;
  project: string;
  cwd?: string;
  branch: string | null;
  archivedAt: string;
  provider: string;
  status?: string;
  resumable?: boolean;
}

export interface CheckoutWorktreeOption {
  path: string;
  branchName: string | null;
  head: string | null;
  createdAt: string;
  containsCwd: boolean;
}

export interface TimelinePage {
  epoch: string;
  rows: TimelineRow[];
  hasOlder: boolean;
  startCursor: TimelineCursor | null;
}

export interface ProviderOption {
  shownModels?: string[];
  id: string;
  label: string;
  status: string;
  error?: string;
  defaultModeId: string | null;
  modes: { id: string; label: string; description?: string }[];
  models: {
    id: string;
    label: string;
    description?: string;
    legacy?: boolean;
    isDefault: boolean;
    thinking: { id: string; label: string }[];
    defaultThinkingId: string | null;
  }[];
}

/** Every provider a host knows, for its settings page: enabled or not, with catalogue freshness. */
export interface HostProviderInfo extends ProviderOption {
  description?: string;
  docsUrl?: string;
  source: "builtin" | "custom";
  enabled: boolean;
  /** When the daemon last fetched this provider's model catalogue; null before the first fetch. */
  fetchedAt: string | null;
}

export interface ProviderInstallationInfo {
  provider: string;
  installedVersion: string | null;
  installUrl?: string | null;
  docsUrl?: string | null;
  canCheckUpdates: boolean;
  canUpdate: boolean;
  status?: string;
  error?: string | null;
}

export interface ProviderUpdateCheckResult {
  provider: string;
  status: "current" | "available" | "unknown" | "error" | "unsupported";
  versions?: string[];
  message?: string;
}

export interface ProviderUpdateResult {
  provider: string;
  status: "running" | "succeeded" | "failed";
  id?: string;
  startedAt?: string;
  finishedAt?: string;
  message?: string;
  output?: { type: "stdout" | "stderr" | "message"; text: string }[];
}

export type AgentFeatureOption =
  | { type: "toggle"; id: string; label: string; tooltip?: string; value: boolean }
  | { type: "select"; id: string; label: string; tooltip?: string; value: string | null; options: { id: string; label: string }[] };

/** What the composer can change on a running agent: loaded on demand, not streamed. */
export interface AgentConfigOptions {
  canManageProfiles?: boolean;
  canSwitchProvider?: boolean;
  shownModels?: string[];
  models: { id: string; label: string; legacy?: boolean; thinking: { id: string; label: string }[]; defaultThinkingId: string | null }[];
  modes: { id: string; label: string; description?: string }[];
  features: AgentFeatureOption[];
}

export interface AgentConfigChange {
  expectedProvider?: string;
  model?: string;
  thinkingOptionId?: string;
  modeId?: string;
  feature?: { id: string; value: string | boolean };
}

export interface ProjectOption {
  key: string;
  name: string;
  rootPath: string;
  kind: string;
}

/** A project's paseo.json as the daemon reads it; revision guards concurrent edits. */
export interface ProjectConfigState {
  rootPath: string;
  /** null when the project has no paseo.json yet. */
  config: Record<string, unknown> | null;
  revision: { mtimeMs: number; size: number } | null;
  /** Setup changes not yet committed: new worktrees are created from the committed file. */
  uncommittedSetup?: boolean;
}

export interface ForkContextAttachment {
  type: "text";
  mimeType: "text/plain";
  contextKind?: string;
  title?: string | null;
  text: string;
}

export interface ForkContextResult {
  attachment: ForkContextAttachment | null;
  itemCount: number;
}

export interface WorkspaceScriptInfo {
  tunnel?: { exposureId: string; providerId: string; state: string; url: string | null; stability: string | null; detail: string | null; error: string | null } | null;
  scriptName: string;
  type: "script" | "service";
  port: number | null;
  proxyUrl: string | null;
  lifecycle: string;
  health: string | null;
  exitCode: number | null;
  terminalId: string | null;
}

export const LABEL_COLORS = ["violet", "sky", "emerald", "orange", "pink", "indigo", "teal", "red", "amber", "blue"] as const;
export type WorkspaceLabelColor = typeof LABEL_COLORS[number];

export interface WorkspaceLabelDef {
  name: string;
  color: WorkspaceLabelColor;
}

export type WorktreeCreateSpec =
  | { mode: "branch-off"; newBranch: string; base?: string }
  | { mode: "checkout-branch"; branch: string }
  | { mode: "checkout-pr"; prNumber: number };

export interface ImportableSessionEntry {
  providerId: string;
  providerLabel: string;
  providerHandleId: string;
  cwd: string;
  title: string | null;
  firstPromptPreview: string | null;
  lastPromptPreview: string | null;
  lastActivityAt: string;
}

export interface ImportableSessionsResponse {
  entries: ImportableSessionEntry[];
  filteredAlreadyImportedCount?: number;
  providerErrors?: { provider: string; message: string }[];
}

export interface PluginRegistryListing {
  scorecard?: PluginScorecardGlance & { review?: NonNullable<PluginScorecardGlance["review"]> & { noteCount: number } };
  requirements?: { paseo?: string };
  links?: PluginActionLink[];
  funding?: ResolvedPluginFundingLink[];
  id: string;
  name: string;
  description: string;
  categories: string[];
  author: { github: string; name?: string };
  repositoryUrl: string;
  license?: string;
  installs?: number;
  updatedAt: string;
  version?: string;
}

export interface PluginRegistryIndex {
  registryName: string;
  registryUrl: string;
  categories: { slug: string; label: string; description?: string }[];
  featured: string[];
  plugins: PluginRegistryListing[];
}

export interface PluginRegistryDetail extends PluginRegistryListing {
  health?: PluginHealth;
  review?: PluginReview;
  history?: PluginRevision[];
  readme: string;
}

export interface CreateSessionRequest {
  systemPrompt?: string;
  enableGenUi?: boolean;
  toolPolicy?: {
    preapproved: ({ kind: "tool"; name: string } | { kind: "mcp"; server: string; tool: string })[];
    unmatched: "ask" | "deny";
  };
  idempotencyKey: string;
  cwd: string;
  provider: string;
  model?: string;
  modeId?: string;
  thinkingOptionId?: string;
  featureValues?: Record<string, unknown>;
  prompt?: string;
  /** Start in a new git worktree on this new branch (legacy shorthand). */
  worktreeBranch?: string;
  worktree?: WorktreeCreateSpec;
  workspaceId?: string;
  attachments?: ForkContextAttachment[];
  /** Staged draft attachment IDs (images or files uploaded before session creation). */
  attachmentIds?: string[];
  /** Client-generated UUID for the initial user message (image storage & optimistic deduplication). */
  clientMessageId?: string;
}

export const BOARD_COLUMNS = ["Backlog", "Todo", "Doing", "Done"] as const;
export const CARD_TAGS_MAX = 10, CARD_TAG_MAX = 40;
/** Keep the first spelling of each tag, including when combining tags across cards. */
export function boardTags(values: string[]) {
  const tags = new Map<string, string>();
  for (const value of values) {
    const tag = value.trim(), key = tag.toLowerCase();
    if (tag && !tags.has(key)) tags.set(key, tag);
  }
  return [...tags.values()];
}
export interface Board {
  revision: number;
  cards: BoardCard[];
}
/** A task on the board. Description and comments are Markdown; optional on older cards. */
export interface BoardCard {
  id: string;
  title: string;
  column: (typeof BOARD_COLUMNS)[number];
  tags?: string[];
  botWorkspaceId?: string | null;
  hostId: string | null;
  agentId: string | null;
  description?: string;
  comments?: CardComment[];
  createdAt?: number;
  updatedAt?: number;
}
export interface CardComment {
  id: string;
  text: string;
  /** Milliseconds. */
  at: number;
}
/** PATCH /api/board/cards/:id: only the fields present change. */
export interface CardPatch {
  title?: string;
  column?: BoardCard["column"];
  tags?: string[];
  botWorkspaceId?: string | null;
  description?: string;
  link?: { hostId: string; agentId: string } | null;
}

export interface ServerQueuedMessage {
  source?: "host" | "local";
  held?: boolean;
  providerSwitch?: { provider: string; model?: string | null; modeId?: string | null; thinkingOptionId?: string | null } | null;
  id: string; host: string; agent: string; text: string; attachmentNames: string[];
  error?: string; sending?: boolean; paused?: boolean;
}

/** Draft only: the daemon switches provider with the next message. */
export interface PendingProviderSwitch {
  provider: ProviderOption;
  model: string;
  modeId?: string;
  thinkingOptionId?: string;
}
