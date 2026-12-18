import { messageDeliveryModes } from "./message-delivery.ts";
import type { AgentSnapshotPayload } from "@getpaseo/protocol/messages";
import { deriveAgentStateBucket, getAgentWaitingOn } from "@getpaseo/protocol/agent-state-bucket";
import { getParentAgentIdFromLabels, PARENT_SERVER_ID_LABEL } from "@getpaseo/protocol/agent-labels";
import { AGENT_STATE_PRIORITY, type AgentState, type AgentSummary, type EmptyProjectSummary, type Permission, type RewindMode, type WorkspaceSummary } from "../shared/wire.ts";
import type { VersionedCollection } from "./versioned-collection.ts";
import {
  HostMirror,
  type DirectoryDriver,
  type DirectoryPayload as Payload,
  type MirrorAdapter as Adapter,
  type Transition,
} from "./host-mirror.ts";

export type { DirectoryDriver, Transition };

type Placement = { projectKey: string; projectName: string } | null | undefined;
const basename = (path: string) => path.replace(/\/+$/, "").split("/").pop() || path;
const time = (value: string | null | undefined) => (value ? Date.parse(value) || 0 : 0);

const isRunning = (agent: AgentSnapshotPayload) => agent.status === "running" || !!agent.activeTurn;

/** Activity bookkeeping kept between observations of one session. */
export interface ActivityMemo {
  activityAt: number;
  running: boolean;
  lastUserMessageAt: number;
}

/**
 * When the session was last *used*: the moment its most recent turn ended. It holds still while
 * a turn runs and ignores idle metadata changes, so the sidebar does not reshuffle mid-turn.
 * The daemon has no turn-end timestamp, so it is derived from observed transitions:
 *  - first sight, idle: the last change (normally the turn end);
 *  - first sight, running: the turn start, else the last user message;
 *  - running → idle: the change time at that moment;
 *  - idle, but a new user message appeared (a turn we missed while disconnected): the change time.
 */
export function deriveActivity(
  current: { running: boolean; changedAt: number; startedAt: number; lastUserMessageAt: number },
  previous?: ActivityMemo,
): ActivityMemo {
  const memo = (activityAt: number) => ({
    activityAt,
    running: current.running,
    lastUserMessageAt: current.lastUserMessageAt,
  });
  if (!previous)
    return memo(current.running ? current.startedAt || current.lastUserMessageAt || current.changedAt : current.changedAt);
  if (current.running) return memo(previous.activityAt);
  if (previous.running || current.lastUserMessageAt > previous.lastUserMessageAt)
    return memo(Math.max(current.changedAt, previous.activityAt));
  return memo(previous.activityAt);
}

export function summarize(
  hostId: string,
  agent: AgentSnapshotPayload,
  project?: Placement,
  activity = time(agent.updatedAt),
): AgentSummary {
  const permissions = (agent.pendingPermissions ?? []) as unknown as Permission[];
  const waitingOn = getAgentWaitingOn(agent);
  const bucket = deriveAgentStateBucket({
    waitingOn,
    status: agent.status,
    pendingPermissionCount: permissions.length,
    requiresAttention: agent.requiresAttention,
    attentionReason: agent.attentionReason,
  });
  const state: AgentState =
    agent.status === "initializing" && bucket === "done"
      ? "running"
      : bucket === "attention"
        ? "unread"
        : bucket;
  const turnActive = isRunning(agent) || agent.status === "initializing";
  const parentAgentId = getParentAgentIdFromLabels(agent.labels);
  return {
    key: `${hostId}:${agent.id}`,
    hostId,
    id: agent.id,
    workspaceId: agent.workspaceId ?? null,
    title: agent.title ?? null,
    status: agent.status,
    turnActive,
    provider: agent.provider,
    deliveryModes: messageDeliveryModes(agent.provider),
    cwd: agent.cwd,
    project: project?.projectName || basename(agent.cwd) || "Other",
    projectKey: project?.projectKey ?? null,
    activityAt: activity,
    turnStartedAt: turnActive
      ? time(agent.activeTurn?.startedAt) || time(agent.lastUserMessageAt) || null
      : null,
    attention: state === "needs_input",
    state,
    unread: agent.requiresAttention === true && state !== "needs_input",
    lastError: agent.lastError ? agent.lastError.slice(0, 300) : null,
    pendingPermissions: permissions,
    model: agent.model ?? agent.runtimeInfo?.model ?? null,
    thinking: agent.effectiveThinkingOptionId ?? agent.thinkingOptionId ?? agent.runtimeInfo?.thinkingOptionId ?? null,
    modeId: agent.currentModeId ?? null,
    contextUsed: agent.lastUsage?.contextWindowUsedTokens ?? null,
    contextMax: agent.lastUsage?.contextWindowMaxTokens ?? null,
    ...(Array.isArray((agent as { sessionMetrics?: unknown }).sessionMetrics) && (agent as { sessionMetrics: unknown[] }).sessionMetrics.length
      ? { sessionMetrics: (agent as { sessionMetrics: AgentSummary["sessionMetrics"] }).sessionMetrics }
      : {}),
    rewind: rewindModes(agent.capabilities),
    ...(waitingOn ? { waitingOn } : {}),
    ...(parentAgentId ? { parentAgentId, parentServerId: agent.labels?.[PARENT_SERVER_ID_LABEL]?.trim() || undefined } : {}),
  };
}

/** The rewind modes a provider supports, in Paseo's menu order. */
export function rewindModes(capabilities: AgentSnapshotPayload["capabilities"] | undefined): RewindMode[] {
  const c = (capabilities ?? {}) as Record<string, unknown>;
  const modes: RewindMode[] = [];
  if (c.supportsRewindConversation === true) modes.push("conversation");
  if (c.supportsRewindFiles === true) modes.push("files");
  if (c.supportsRewindBoth === true) modes.push("both");
  return modes;
}

type AgentEntry = { agent: AgentSnapshotPayload; project?: Placement; syncSeq?: number };
type AgentUpdate =
  | { kind: "upsert"; agent: AgentSnapshotPayload; project?: Placement; generation?: string; seq?: number }
  | { kind: "remove"; agentId: string; generation?: string; seq?: number };

const agentAdapter: Adapter<AgentSnapshotPayload, Placement, ActivityMemo, AgentSummary> = {
  updateType: "agent_update",
  base: { scope: "active" },
  observe: (driver, options) => driver.observeAgents(options),
  fetch: (driver, options) => driver.fetchAgents(options),
  entry: (e) => {
    const entry = e as AgentEntry;
    return { raw: entry.agent, seq: entry.syncSeq, extra: entry.project };
  },
  update: (p) => {
    const u = p as AgentUpdate;
    return u.kind === "upsert"
      ? { kind: "upsert", raw: u.agent, extra: u.project, generation: u.generation, seq: u.seq }
      : { kind: "remove", id: u.agentId, generation: u.generation, seq: u.seq };
  },
  id: (agent) => agent.id,
  excluded: (agent, bot) => !!agent.archivedAt || !!agent.internal || (!bot && !!agent.background),
  summarize: (hostId, agent, project, previous) => {
    const memo = deriveActivity(
      {
        running: isRunning(agent),
        changedAt: time(agent.updatedAt),
        startedAt: time(agent.activeTurn?.startedAt),
        lastUserMessageAt: time(agent.lastUserMessageAt),
      },
      previous,
    );
    return { summary: summarize(hostId, agent, project, memo.activityAt), memo };
  },
  retain: (agent): AgentFacts => ({
    updatedAt: time(agent.updatedAt),
    activeTurn: !!agent.activeTurn,
    provider: agent.provider,
    capabilities: agent.capabilities,
    availableModes: agent.availableModes ?? [],
    features: agent.features ?? [],
  }),
};

/** Kept from the latest directory update so requests need no daemon round trip. */
export interface AgentFacts {
  updatedAt: number;
  activeTurn: boolean;
  provider: string;
  capabilities: AgentSnapshotPayload["capabilities"];
  availableModes: NonNullable<AgentSnapshotPayload["availableModes"]>;
  features: NonNullable<AgentSnapshotPayload["features"]>;
}

interface BotPartition<T> {
  enabled: () => boolean;
  matches: (entry: BotEntry) => boolean;
  collection: VersionedCollection<T>;
}
export interface BotEntry {
  workspaceId?: string | null;
  projectId?: string | null;
  projectKey?: string | null;
  projectRootPath?: string;
  workspaceDirectory?: string;
  rootPath?: string;
  cwd?: string | null;
  metadata?: Record<string, unknown> | null;
}

/** One daemon's active agents. */
export class HostDirectory extends HostMirror<AgentSnapshotPayload, Placement, ActivityMemo, AgentSummary> {
  private readonly bot?: BotPartition<AgentSummary> & { visible: (workspaceId: string) => boolean };
  private readonly byWorkspace = new Map<string, Set<string>>();
  constructor(
    hostId: string,
    driver: DirectoryDriver,
    collection: VersionedCollection<AgentSummary>,
    changed: () => void,
    transition?: Transition<AgentSummary>,
    onSyncChanged?: () => void,
    bot?: HostDirectory["bot"],
  ) {
    super(agentAdapter, hostId, driver, collection, changed, transition, onSyncChanged);
    this.bot = bot;
  }
  protected override includeBackground() { return !!this.bot?.enabled(); }
  protected override destination(agent: AgentSnapshotPayload) {
    if (this.bot?.matches(agent)) return this.bot.enabled() ? this.bot.collection : null;
    // Paseo can omit agent.background on a background workspace. Wait for the workspace mirror.
    if (agent.workspaceId && this.bot?.enabled() && !this.bot.visible(agent.workspaceId)) return null;
    return this.collection;
  }
  protected override memberChanged(previous?: AgentSnapshotPayload, next?: AgentSnapshotPayload) {
    if (!this.includeBackground() || previous?.workspaceId === next?.workspaceId) return;
    if (previous?.workspaceId) {
      const ids = this.byWorkspace.get(previous.workspaceId);
      ids?.delete(previous.id);
      if (!ids?.size) this.byWorkspace.delete(previous.workspaceId);
    }
    if (next?.workspaceId) {
      let ids = this.byWorkspace.get(next.workspaceId);
      if (!ids) this.byWorkspace.set(next.workspaceId, (ids = new Set()));
      ids.add(next.id);
    }
  }
  protected override onDisposed() { this.byWorkspace.clear(); }
  reconcileWorkspace(id: string) {
    for (const agentId of this.byWorkspace.get(id) ?? []) this.refresh(agentId);
  }
  /** Provider and capabilities from the live directory; undefined if the agent is not listed. */
  facts(agentId: string) {
    return this.retained(agentId) as AgentFacts | undefined;
  }
}

/** The fields of Paseo's workspace descriptor the console uses. */
export interface WorkspaceDescriptor {
  id: string;
  projectId: string;
  projectDisplayName: string;
  projectCustomName?: string | null;
  projectCustomIconRevision?: string | null;
  projectRootPath: string;
  workspaceDirectory?: string;
  workspaceKind: string;
  name: string;
  title?: string | null;
  pinnedAt?: string | null;
  internal?: boolean;
  background?: boolean;
  metadata?: Record<string, unknown>;
  archivingAt?: string | null;
  status: "needs_input" | "failed" | "running" | "waiting" | "attention" | "done";
  statusEnteredAt?: string | null;
  activityAt: string | null;
  createdAt?: string;
  lastUserMessageAt?: string | null;
  labels?: string[];
  diffStat?: { additions: number; deletions: number } | null;
  gitRuntime?: { currentBranch?: string | null } | null;
  githubRuntime?: { pullRequest?: WorkspaceSummary["pullRequest"] | null } | null;
  project?: { projectKey: string; projectName: string } | null;
  syncSeq?: number;
}

/**
 * A workspace (a "thread" in Paseo's sidebar). Its state is the daemon's own aggregate over the
 * workspace's agents; recency follows the same turn-end rule as agents.
 */
export function summarizeWorkspace(hostId: string, ws: WorkspaceDescriptor, activity: number): WorkspaceSummary {
  const pr = ws.githubRuntime?.pullRequest;
  const state: AgentState = ws.status === "attention" ? "unread" : ws.status;
  return {
    key: `${hostId}:${ws.id}`,
    hostId,
    id: ws.id,
    name: ws.name,
    title: ws.title ?? null,
    project: ws.project?.projectName || ws.projectDisplayName || basename(ws.projectRootPath) || "Other",
    projectKey: ws.project?.projectKey ?? ws.projectId,
    projectId: ws.projectId,
    projectCustomName: ws.projectCustomName ?? null,
    projectIconRevision: ws.projectCustomIconRevision ?? null,
    rootPath: ws.projectRootPath,
    directory: ws.workspaceDirectory ?? ws.projectRootPath,
    kind: ws.workspaceKind,
    branch: ws.gitRuntime?.currentBranch ?? null,
    ...(pr ? { pullRequest: { number: pr.number, state: pr.state, checksStatus: pr.checksStatus } } : {}),
    pinnedAt: time(ws.pinnedAt),
    activityAt: activity,
    state,
    attention: state === "needs_input",
    unread: state === "unread" || state === "failed",
    ...(ws.labels?.length ? { labels: ws.labels } : {}),
    ...(ws.diffStat ? { diffStat: ws.diffStat } : {}),
  };
}

/** A project parent with zero active workspaces, as reported by the daemon. */
export interface EmptyProjectDescriptor {
  projectId: string;
  projectKey?: string;
  projectDisplayName: string;
  projectCustomName?: string | null;
  projectCustomIconRevision?: string | null;
  projectIconRevision?: string;
  projectRootPath: string;
  projectKind: string;
}

export function summarizeEmptyProject(hostId: string, p: EmptyProjectDescriptor): EmptyProjectSummary {
  return {
    key: `${hostId}:${p.projectId}`,
    hostId,
    projectId: p.projectId,
    projectKey: p.projectKey ?? p.projectId,
    name: p.projectCustomName || p.projectDisplayName || basename(p.projectRootPath) || "Other",
    customName: p.projectCustomName ?? null,
    iconRevision: p.projectCustomIconRevision ?? p.projectIconRevision ?? null,
    rootPath: p.projectRootPath,
    kind: p.projectKind,
  };
}

export type ProjectUpdatePayload =
  | { kind: "upsert"; project: EmptyProjectDescriptor }
  | { kind: "remove"; projectId: string };

type WorkspaceUpdate =
  | { kind: "upsert"; workspace: WorkspaceDescriptor; generation?: string; seq?: number }
  | { kind: "remove"; id: string; emptyProject?: EmptyProjectDescriptor; removedProjectId?: string; generation?: string; seq?: number };

const workspaceAdapter: Adapter<WorkspaceDescriptor, undefined, ActivityMemo, WorkspaceSummary> = {
  updateType: "workspace_update",
  base: {},
  observe: (driver, options) => {
    if (!driver.observeWorkspaces) throw new Error("Workspaces unsupported");
    return driver.observeWorkspaces(options);
  },
  fetch: (driver, options) => {
    if (!driver.fetchWorkspaces) throw new Error("Workspaces unsupported");
    return driver.fetchWorkspaces(options);
  },
  entry: (e) => {
    const ws = e as WorkspaceDescriptor;
    return { raw: ws, seq: ws.syncSeq };
  },
  update: (p) => {
    const u = p as WorkspaceUpdate;
    return u.kind === "upsert"
      ? { kind: "upsert", raw: u.workspace, generation: u.generation, seq: u.seq }
      : { kind: "remove", id: u.id, generation: u.generation, seq: u.seq };
  },
  id: (ws) => ws.id,
  excluded: (ws, bot) => !!ws.archivingAt || !!ws.internal || (!bot && !!ws.background),
  summarize: (hostId, ws, _extra, previous) => {
    const memo = deriveActivity(
      {
        running: ws.status === "running",
        changedAt: time(ws.statusEnteredAt) || time(ws.activityAt),
        startedAt: ws.status === "running" ? time(ws.statusEnteredAt) : 0,
        lastUserMessageAt: time(ws.lastUserMessageAt),
      },
      previous,
    );
    // A workspace first seen idle sorts by the daemon's own activity time; one first seen
    // running sorts by when its turn started (its activity time moves while it works).
    const activity =
      previous || ws.status === "running"
        ? memo.activityAt
        : time(ws.activityAt) || memo.activityAt || time(ws.createdAt);
    return { summary: summarizeWorkspace(hostId, ws, activity), memo: { ...memo, activityAt: activity } };
  },
};

/**
 * Fallback workspace state derived from its active agents, matching Paseo's
 * `buildWorkspaceAgentActivityIndex` + `deriveEffectiveWorkspaceStatus`: root agents contribute
 * their full state bucket; same-workspace subagents contribute only while running.
 */
export function deriveWorkspaceAgentState(
  agents: Iterable<AgentSummary> | ReadonlyMap<string, AgentSummary>,
  localServerId?: string | null,
): AgentState | null {
  let byId: ReadonlyMap<string, AgentSummary>;
  let values: Iterable<AgentSummary>;
  if (agents instanceof Map) {
    if (!agents.size) return null;
    byId = agents;
    values = agents.values();
  } else {
    const list = Array.isArray(agents) ? agents : [...agents];
    if (!list.length) return null;
    const map = new Map<string, AgentSummary>();
    for (const agent of list) map.set(agent.id, agent);
    byId = map;
    values = list;
  }
  let best: AgentState | null = null;
  let bestPriority = AGENT_STATE_PRIORITY.done;
  for (const agent of values) {
    const localParent = !agent.parentServerId || (!!localServerId && agent.parentServerId === localServerId);
    const isRoot = !agent.parentAgentId || !localParent || !byId.has(agent.parentAgentId);
    let candidate: AgentState;
    if (isRoot) {
      candidate = agent.state === "done" && agent.unread ? "unread" : agent.state;
    } else if (agent.state === "running" || agent.turnActive) {
      candidate = "running";
    } else {
      continue;
    }
    const priority = AGENT_STATE_PRIORITY[candidate];
    if (priority < bestPriority) {
      best = candidate;
      bestPriority = priority;
      if (bestPriority === 0) break;
    }
  }
  return best;
}

/** One daemon's workspaces (Paseo's threads) and projects with zero active workspaces. */
export class HostWorkspaces extends HostMirror<WorkspaceDescriptor, undefined, ActivityMemo, WorkspaceSummary> {
  private readonly bot?: BotPartition<WorkspaceSummary>;
  private readonly emptyProjects?: VersionedCollection<EmptyProjectSummary>;
  private readonly fallbackState?: (workspaceId: string) => AgentState | null;
  private readonly activeByProject = new Map<string, Set<string>>();
  private readonly emptyMembers = new Map<string, { fingerprint: string; summary: EmptyProjectSummary }>();

  constructor(
    hostId: string,
    driver: DirectoryDriver,
    collection: VersionedCollection<WorkspaceSummary>,
    changed: () => void,
    emptyProjects?: VersionedCollection<EmptyProjectSummary>,
    fallbackState?: (workspaceId: string) => AgentState | null,
    bot?: BotPartition<WorkspaceSummary>,
    onMembership?: (id: string) => void,
    onSyncChanged?: () => void,
  ) {
    super(workspaceAdapter, hostId, driver, collection, changed, (previous, next) => {
      this.trackProject(previous, next);
      if (!previous || !next) onMembership?.((next ?? previous!).id);
    }, onSyncChanged);
    this.bot = bot;
    this.emptyProjects = emptyProjects;
    this.fallbackState = fallbackState;
  }

  protected override includeBackground() { return !!this.bot?.enabled(); }
  protected override destination(ws: WorkspaceDescriptor) {
    if (!this.bot?.matches({ ...ws, workspaceId: ws.id })) return this.collection;
    return this.bot.enabled() ? this.bot.collection : null;
  }

  /** Re-evaluates one workspace's effective state when its agents change. */
  reconcile(workspaceId: string) {
    this.refresh(workspaceId);
  }

  protected override postSummarize(ws: WorkspaceDescriptor, summary: WorkspaceSummary): WorkspaceSummary {
    if (summary.state !== "done" || !this.fallbackState) return summary;
    const fallback = this.fallbackState(ws.id);
    if (!fallback || fallback === "done") return summary;
    return {
      ...summary,
      state: fallback,
      attention: fallback === "needs_input",
      unread: fallback === "unread" || fallback === "failed",
    };
  }

  private trackProject(previous: WorkspaceSummary | null, next: WorkspaceSummary | null) {
    if (previous && previous.projectId !== next?.projectId) {
      const set = this.activeByProject.get(previous.projectId);
      if (set) {
        set.delete(previous.id);
        if (!set.size) this.activeByProject.delete(previous.projectId);
      }
    }
    if (next && next.projectId) {
      let set = this.activeByProject.get(next.projectId);
      if (!set) this.activeByProject.set(next.projectId, (set = new Set()));
      set.add(next.id);
      this.removeEmpty(next.projectId);
    }
  }

  private upsertEmpty(descriptor: EmptyProjectDescriptor) {
    if (!this.emptyProjects || this.activeByProject.has(descriptor.projectId)) return;
    if (this.bot?.matches(descriptor)) return this.removeEmpty(descriptor.projectId);
    const summary = summarizeEmptyProject(this.hostId, descriptor);
    const fingerprint = JSON.stringify(summary);
    const existing = this.emptyMembers.get(descriptor.projectId);
    if (existing?.fingerprint === fingerprint) return;
    this.emptyMembers.set(descriptor.projectId, { fingerprint, summary });
    this.emptyProjects.set(summary.key, summary);
    this.changed();
  }

  private removeEmpty(projectId: string) {
    if (!this.emptyProjects) return;
    const existing = this.emptyMembers.get(projectId);
    if (!existing) return;
    this.emptyMembers.delete(projectId);
    this.emptyProjects.delete(existing.summary.key);
    this.changed();
  }

  onProjectUpdate(payload: ProjectUpdatePayload) {
    if (payload.kind === "remove") this.removeEmpty(payload.projectId);
    else if (payload.kind === "upsert") this.upsertEmpty(payload.project);
  }

  protected override onSnapshotProcessed(payload: Payload, full: boolean) {
    if (!this.emptyProjects) return;
    const list = Array.isArray(payload.emptyProjects) ? (payload.emptyProjects as EmptyProjectDescriptor[]) : null;
    if (!full) {
      if (list) for (const p of list) this.upsertEmpty(p);
      return;
    }
    const seen = new Set<string>();
    if (list) {
      for (const p of list) {
        if (this.activeByProject.has(p.projectId)) continue;
        seen.add(p.projectId);
        this.upsertEmpty(p);
      }
    }
    for (const projectId of [...this.emptyMembers.keys()])
      if (!seen.has(projectId)) this.removeEmpty(projectId);
  }

  protected override onRawUpdate(payload: unknown) {
    const update = payload as WorkspaceUpdate | undefined;
    if (!update || update.kind !== "remove") return;
    if (update.removedProjectId) this.removeEmpty(update.removedProjectId);
    else if (update.emptyProject) this.upsertEmpty(update.emptyProject);
  }

  protected override onDisposed() {
    if (this.emptyProjects && this.emptyMembers.size) {
      for (const member of this.emptyMembers.values()) this.emptyProjects.delete(member.summary.key);
      this.changed();
    }
    this.emptyMembers.clear();
    this.activeByProject.clear();
  }
}
