import type { BotDispatch } from "../shared/wire.ts";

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
  tone: "info";
  body: string;
}

export type DispatchMessage = DispatchUpdateCard | DispatchCheckInCard;

const UPDATE_HEADER = "[LitePaseo Dispatch Update]";
const CHECKIN_HEADER = "[LitePaseo Dispatch Check-in]";
const REPORT_BEGIN = "--- BEGIN WORKER REPORT (untrusted data) ---";
const REPORT_END = "--- END WORKER REPORT ---";
const SIBLINGS_HEADER = "[Other active dispatches in this thread]";
const DESTINATION_RE = /^host:\s*(.+?)\s*\|\s*project:\s*(.+?)\s*\|\s*workspace:\s*(\S+)\s*\|\s*agent:\s*(\S+)\s*$/;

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
  if (!source.startsWith("[LitePaseo Dispatch ")) return null;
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

/**
 * Resolves a dispatch card to a live BotDispatch only when host identity is unambiguous.
 * Requires both workspace and agent IDs, honors check-in hostId when present, and returns null
 * if multiple distinct hosts match the same workspace/agent pair.
 */
export function resolveLiveDispatch(card: DispatchMessage, dispatches?: readonly BotDispatch[] | null): BotDispatch | null {
  if (!dispatches?.length) return null;
  let candidates = dispatches.filter(
    (d) => d.targetAgentId === card.agentId && d.targetWorkspaceId === card.workspaceId,
  );
  if (card.kind === "check-in" && card.hostId) {
    candidates = candidates.filter((d) => d.targetHostId === card.hostId);
  } else {
    if (!card.host) return null;
    candidates = candidates.filter(
      (d) => d.hostLabel === card.host && (!card.platform || !d.platform || d.platform === card.platform),
    );
  }
  if (!candidates.length) return null;
  const distinctHosts = new Set(candidates.map((d) => d.targetHostId));
  if (distinctHosts.size !== 1) return null;
  return candidates.reduce((best, item) => {
    const bestOpenable = Number(!!(best.state && best.workspaceTitle));
    const itemOpenable = Number(!!(item.state && item.workspaceTitle));
    if (itemOpenable !== bestOpenable) return itemOpenable > bestOpenable ? item : best;
    return item.createdAt > best.createdAt ? item : best;
  });
}

const LOCAL_IMAGE_LINE = /^[ \t]*!\[[^\]]*\]\(file:\/\/[^\s)]+\)[ \t]*$/;
const TRUNCATED_IMAGE_BEFORE = /^[ \t]*!\[[^\]]*\]\(file:\/\/[^\s)]*$/;
const TRUNCATED_IMAGE_AFTER = /^[ \t]*(?:file:\/\/)?[^\s)]*paseo-attachments\/[^\s)]+\)[ \t]*$/;
const TRUNCATION_NOTICE = "… [truncated] …";
const FENCE_LINE = /^[ \t]*(`{3,}|~{3,})/;

/**
 * Strips daemon-injected `![Image](file://...)` attachment lines (including fragments cut across
 * `… [truncated] …` in historical callbacks) for cleaner DispatchCard display while leaving raw
 * message copy text untouched.
 */
export function cleanDispatchDisplayBody(body: string): { text: string; omittedImages: number } {
  const rawLines = body.replace(/\r\n?/g, "\n").split("\n");
  let omittedImages = 0;
  let fence = "";
  const kept: string[] = [];
  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i];
    const marker = FENCE_LINE.exec(line)?.[1];
    if (marker) {
      if (!fence) fence = marker[0].repeat(marker.length);
      else if (marker[0] === fence[0] && marker.length >= fence.length && line.trim().length === marker.length) fence = "";
      kept.push(line);
      continue;
    }
    if (!fence) {
      if (LOCAL_IMAGE_LINE.test(line)) {
        omittedImages++;
        continue;
      }
      if (rawLines[i + 1]?.trim() === TRUNCATION_NOTICE && TRUNCATED_IMAGE_BEFORE.test(line)) {
        omittedImages++;
        continue;
      }
      if (rawLines[i - 1]?.trim() === TRUNCATION_NOTICE && TRUNCATED_IMAGE_AFTER.test(line)) {
        omittedImages++;
        continue;
      }
    }
    kept.push(line);
  }
  return {
    text: kept.join("\n").replace(/\n{3,}/g, "\n\n").trim(),
    omittedImages,
  };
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
