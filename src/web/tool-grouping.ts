import type { TimelineRow } from "../shared/wire.ts";
import { diffStats, editDiff, fileTool, normalizeToolPath, toolDisplay, toolStatus } from "./timeline-display.ts";

export interface DisplayRow {
  row: TimelineRow;
  members?: TimelineRow[];
  footerSeq: number;
}

/** Group before applying density filters: a hidden row still breaks a run. */
export function groupDisplayRows(rows: readonly TimelineRow[], cwd: string): DisplayRow[] {
  const display: DisplayRow[] = [];
  let previous: { kind: string; path: string } | null = null;
  for (const row of rows) {
    const file = row.item.type === "tool_call" ? fileTool(row.item) : null;
    const path = file && normalizeToolPath(file.path, cwd);
    const current = path && file ? { kind: file.kind, path } : null;
    const last = display.at(-1);
    if (last && current && previous?.kind === current.kind && previous.path === current.path && last.row.turnId === row.turnId) {
      (last.members ??= [last.row]).push(row);
      last.footerSeq = row.seqStart;
    } else {
      display.push({ row, footerSeq: row.seqStart });
    }
    previous = current;
  }
  return display;
}

const cachedDiffStats = new WeakMap<TimelineRow["item"], { add: number; del: number }>();
const memberDiffStats = (item: TimelineRow["item"]) => {
  let stats = cachedDiffStats.get(item);
  if (!stats) {
    stats = diffStats(editDiff(item));
    cachedDiffStats.set(item, stats);
  }
  return stats;
};

export function summarizeToolGroup(members: readonly TimelineRow[], cwd?: string) {
  const latest = members.at(-1)!;
  const display = toolDisplay(latest.item, cwd);
  const status = toolStatus(latest.item);
  const failed = members.some((row) => toolStatus(row.item) === "failed");
  let meta = display.meta;
  if (members.length > 1 && display.kind === "edit") {
    let add = 0, del = 0;
    for (const row of members) {
      const stats = memberDiffStats(row.item);
      add += stats.add;
      del += stats.del;
    }
    meta = add || del ? `+${add} −${del}` : "";
  } else if (members.length > 1 && display.kind === "write") {
    const lines = members.reduce((total, row) => total + (parseInt((row === latest ? display : toolDisplay(row.item, cwd)).meta, 10) || 0), 0);
    meta = lines ? `${lines} ${lines === 1 ? "line" : "lines"}` : "";
  }
  return { ...display, meta, status, failed };
}

/** Zero-based step, bounded as members appear or leave the window. */
export const toolStepIndex = (index: number, count: number) => Math.max(0, Math.min(index, count - 1));
