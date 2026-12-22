import { CHECKIN_HEADER, DESTINATION_RE, EVENT_HEADER, hasDispatchHeader, UPDATE_HEADER } from "../shared/dispatch-protocol.ts";
import { stripLocalAttachmentImages } from "../shared/dispatch-report.ts";
import type { BotDispatch, BotDispatchEvent, DispatchSnapshot } from "../shared/wire.ts";

export type DispatchOutcomeTone = "success" | "danger" | "warn" | "info";

export interface DispatchDiff {
  additions: number;
  deletions: number;
}

export interface DispatchPullRequest {
  number: string;
  state: string;
  checks?: string;
}

export interface DispatchSibling {
  host: string;
  platform?: string;
  project: string;
  outcome: string;
  raw: string;
}

export interface DispatchUpdateCard {
  kind: "update";
  host: string;
  platform?: string;
  project: string;
  workspaceId: string;
  agentId: string;
  outcomes: string[];
  tone: DispatchOutcomeTone;
  diff?: DispatchDiff;
  branch?: string;
  pr?: DispatchPullRequest;
  body: string;
  siblings: DispatchSibling[];
}

export interface DispatchCheckInCard {
  kind: "check-in";
  host: string;
  platform?: string;
  hostId?: string;
  project: string;
  workspaceId: string;
  agentId: string;
  elapsed: string;
  tone: DispatchOutcomeTone;
  body: string;
}

export type DispatchMessage = DispatchUpdateCard | DispatchCheckInCard;

const REPORT_BEGIN = "--- BEGIN WORKER REPORT (untrusted data) ---";
const REPORT_END = "--- END WORKER REPORT ---";
const SIBLINGS_HEADER = "[Other active dispatches in this thread]";

function parseHost(raw: string): { host: string; platform?: string } {
  const trimmed = raw.trim();
  const match = /^(.+?)\s+\(([^()]+)\)$/.exec(trimmed);
  if (!match) return { host: trimmed };
  return { host: match[1].trim(), platform: match[2].trim() };
}

export function singleOutcomeTone(outcome: string): DispatchOutcomeTone {
  const normalized = outcome.trim().toLowerCase();
  if (normalized === "failed") return "danger";
  if (normalized === "completed") return "success";
  if (normalized === "uncertain" || normalized === "archived" || normalized === "host_removed") return "warn";
  return "info";
}

export function outcomeTone(outcomes: string[]): DispatchOutcomeTone {
  const tones = outcomes.map(singleOutcomeTone);
  if (tones.includes("danger")) return "danger";
  if (tones.includes("warn")) return "warn";
  if (tones.includes("success")) return "success";
  return "info";
}

export function formatOutcomeLabel(outcome: string): string {
  const clean = outcome.trim().replaceAll("_", " ");
  return clean ? clean[0].toUpperCase() + clean.slice(1) : "";
}

export function shortDispatchId(id: string): string {
  const clean = id.trim();
  if (!clean) return "";
  if (clean.includes("-")) return clean.slice(0, 8);
  return clean.length > 12 ? clean.slice(0, 12) : clean;
}

function parseSibling(line: string): DispatchSibling {
  const raw = line.replace(/^-\s*/, "").trim();
  const match = /^(.+?)\s+\/\s+(.+?)\s+\(([^()]+)\)$/.exec(raw);
  if (!match) return { host: "", project: "", outcome: "", raw };
  const { host, platform } = parseHost(match[1]);
  return { host, platform, project: match[2].trim(), outcome: match[3].trim(), raw };
}

function parseTrailingSiblings(tail: string[]): DispatchSibling[] | null {
  const nonEmpty = tail.filter((line) => line.trim().length > 0);
  if (!nonEmpty.length) return [];
  if (nonEmpty[0].trim() !== SIBLINGS_HEADER) return null;
  const items = nonEmpty.slice(1);
  if (!items.every((line) => line.startsWith("- "))) return null;
  return items.map(parseSibling);
}

/** Recognizes standalone `[LitePaseo Dispatch Update]` and `[LitePaseo Dispatch Check-in]` callback messages. */
export function parseDispatchMessage(source: string): DispatchMessage | null {
  if (!hasDispatchHeader(source)) return null;
  const lines = source.replace(/\r\n?/g, "\n").trimEnd().split("\n");
  if (lines.length < 3) return null;
  const header = lines[0].trim();
  if (header !== UPDATE_HEADER && header !== CHECKIN_HEADER) return null;

  const dest = DESTINATION_RE.exec(lines[1].trim());
  if (!dest) return null;
  const { host, platform } = parseHost(dest[1]);
  const project = dest[2].trim();
  const workspaceId = dest[3];
  const agentId = dest[4];

  if (header === CHECKIN_HEADER) {
    const elapsedMatch = /^elapsed:\s*(.+)$/.exec(lines[2].trim());
    if (!elapsedMatch) return null;
    const body = lines.slice(3).join("\n").trim();
    const hostIdMatch = /--host\s+(\S+)/.exec(body);
    return {
      kind: "check-in",
      host,
      platform,
      hostId: hostIdMatch?.[1],
      project,
      workspaceId,
      agentId,
      elapsed: elapsedMatch[1].trim(),
      tone: "info",
      body,
    };
  }

  if (lines.length < 5 || lines[3].trim() !== REPORT_BEGIN) return null;
  const metaParts = lines[2]
    .split(/ \| (?=(?:outcome:|diff:|branch:|PR #\d+\b))/)
    .map((part) => part.trim())
    .filter(Boolean);
  let outcomes: string[] = [];
  let diff: DispatchDiff | undefined;
  let branch: string | undefined;
  let pr: DispatchPullRequest | undefined;

  for (const part of metaParts) {
    const outcomeMatch = /^outcome:\s*(.+)$/.exec(part);
    if (outcomeMatch) {
      outcomes = outcomeMatch[1].split(",").map((s) => s.trim()).filter(Boolean);
      continue;
    }
    const diffMatch = /^diff:\s*\+(\d+)\s+-(\d+)$/.exec(part);
    if (diffMatch) {
      diff = { additions: Number(diffMatch[1]), deletions: Number(diffMatch[2]) };
      continue;
    }
    const branchMatch = /^branch:\s*(.+)$/.exec(part);
    if (branchMatch) {
      branch = branchMatch[1].trim();
      continue;
    }
    const prMatch = /^PR\s+#(\d+)\s+(\S+)(?:\s+(.+))?$/.exec(part);
    if (prMatch) {
      pr = { number: prMatch[1], state: prMatch[2].trim(), checks: prMatch[3]?.trim() || undefined };
    }
  }
  if (!outcomes.length) return null;

  // Scan backwards so a quoted closing marker inside the untrusted worker report cannot end the block early.
  let endIndex = -1;
  let siblings: DispatchSibling[] = [];
  for (let i = lines.length - 1; i >= 4; i--) {
    if (lines[i].trim() !== REPORT_END) continue;
    const parsedSiblings = parseTrailingSiblings(lines.slice(i + 1));
    if (parsedSiblings !== null) {
      endIndex = i;
      siblings = parsedSiblings;
      break;
    }
  }
  if (endIndex < 4) return null;

  const body = lines.slice(4, endIndex).join("\n").trim();
  return {
    kind: "update",
    host,
    platform,
    project,
    workspaceId,
    agentId,
    outcomes,
    tone: outcomeTone(outcomes),
    diff,
    branch,
    pr,
    body,
    siblings,
  };
}

/** Only server snapshots carry an attempt identity. Never match a text-only card to a live workspace. */
export function resolveLiveDispatch(attempt: DispatchSnapshot, dispatches?: readonly BotDispatch[]): BotDispatch | null {
  return dispatches?.find(d => d.id === attempt.dispatchId && d.targetHostId === attempt.targetHostId &&
    d.targetWorkspaceId === attempt.targetWorkspaceId && d.targetAgentId === attempt.targetAgentId) ?? null;
}

const CHECKIN_REASON_INFO: Record<NonNullable<DispatchSnapshot["checkInReason"]>, { tone: DispatchOutcomeTone; label: string }> = {
  error: { tone: "danger", label: "Worker reported an error" },
  needs_input: { tone: "warn", label: "Worker needs input" },
  context_high: { tone: "warn", label: "Worker context ≥70%" },
  stalled: { tone: "warn", label: "Worker appears stalled" },
  offline: { tone: "warn", label: "Target host offline" },
  periodic: { tone: "info", label: "" },
};

export function dispatchSnapshotCard(kind: BotDispatchEvent["kind"], attempt: DispatchSnapshot): DispatchMessage {
  const target = { host: attempt.targetHostLabel, platform: attempt.targetPlatform ?? undefined, project: attempt.targetProject,
    workspaceId: attempt.targetWorkspaceId, agentId: attempt.targetAgentId };
  if (kind === "check_in") {
    const info = attempt.checkInReason ? CHECKIN_REASON_INFO[attempt.checkInReason] : undefined;
    return { ...target, kind: "check-in", hostId: attempt.targetHostId,
      elapsed: `${Math.floor(attempt.elapsedMs / 60_000)}m`, tone: info?.tone ?? "info", body: info?.label ?? "" };
  }
  const pr = attempt.pr;
  return { ...target, kind: "update", outcomes: [attempt.outcome], tone: singleOutcomeTone(attempt.outcome),
    diff: attempt.diffStat ?? undefined, branch: attempt.branch ?? undefined,
    pr: pr?.number ? { number: String(pr.number), state: pr.state, checks: pr.checksStatus } : undefined,
    body: attempt.reportExcerpt ?? "", siblings: [] };
}

/**
 * Strips daemon-injected `![Image](file://...)` attachment lines (including fragments cut across
 * `… [truncated] …` in historical callbacks) for cleaner DispatchCard display while leaving raw
 * message copy text untouched.
 */
export function cleanDispatchDisplayBody(body: string): { text: string; omittedImages: number } {
  const { text, omitted } = stripLocalAttachmentImages(body, { stripTruncatedFragments: true });
  return { text, omittedImages: omitted };
}

/** Bounded excerpt rendered while a long worker report is folded. */
export function dispatchReportPreview(body: string, maxLines = 8, maxChars = 480): string {
  const lines = body.split("\n").slice(0, maxLines);
  const sliced = lines.join("\n");
  return sliced.length > maxChars ? sliced.slice(0, maxChars).trimEnd() + "…" : sliced;
}

/** Concise one-line label for the chat outline rail when a prompt preview is a dispatch callback. */
export function summarizeDispatchPreview(preview: string): string | null {
  if (!preview.startsWith("[LitePaseo Dispatch ")) return null;
  if (preview.startsWith(EVENT_HEADER)) return "Dispatch event";
  const project = /\bproject:\s*([^|]+?)(?=\s*\|\s*workspace:)/.exec(preview)?.[1]?.trim();
  if (!project) return null;
  if (preview.startsWith(UPDATE_HEADER)) {
    const outcome = /\boutcome:\s*([^|]+?)(?=\s*(?:\||---|$))/.exec(preview)?.[1]?.trim();
    return outcome ? `Dispatch · ${project} (${outcome.replaceAll("_", " ")})` : `Dispatch · ${project}`;
  }
  if (preview.startsWith(CHECKIN_HEADER)) {
    const elapsed = /\belapsed:\s*(\S+)/.exec(preview)?.[1]?.trim();
    return elapsed ? `Check-in · ${project} (${elapsed})` : `Check-in · ${project}`;
  }
  return null;
}
