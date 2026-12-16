import type { TimelineItem, TimelineRow } from "../shared/wire.ts";
import type { DisplayRow } from "./tool-grouping.ts";
import { diffStats, editDiff, fileTool, normalizeToolPath, stripCwd, toolDisplay, toolStatus } from "./timeline-display.ts";

type CompactRow = DisplayRow & { work?: boolean };
const displays = new WeakMap<TimelineItem, ReturnType<typeof toolDisplay>>();
function displayFor(item: TimelineItem) {
  let display = displays.get(item);
  if (!display) {
    display = toolDisplay(item);
    displays.set(item, display);
  }
  return display;
}

/** Reuse the first folded sequence as the card's key, even when its position moves. */
export function compactRows(rows: TimelineRow[], activeTail = false): CompactRow[] {
  const result: CompactRow[] = [];
  let start = 0;
  while (start < rows.length) {
    const turn = rows[start].turnId;
    const members: TimelineRow[] = [];
    let first: TimelineRow | undefined;
    let reply = -1, running = false;
    let i = start;
    for (; i < rows.length; i++) {
      const row = rows[i], item = row.item;
      // Out-of-turn notices and plugins can occur between calls of the same turn.
      if (i > start && ((row.turnId && row.turnId !== turn) || (!row.turnId && item.type === "user_message"))) break;
      if (item.type === "assistant_message") reply = result.length;
      if (item.type === "tool_call" && toolStatus(item) === "running") running = true;
      if (item.type === "reasoning" || (item.type === "tool_call" && displayFor(item).kind !== "question" && !["failed", "canceled"].includes(toolStatus(item)))) {
        members.push(row);
        if (item.type === "reasoning" || displayFor(item).kind !== "sub_agent") {
          first ??= row;
          continue;
        }
      }
      result.push({ row, footerSeq: row.seqStart });
    }
    if (first) {
      const index = running || (activeTail && i === rows.length) || reply < 0 ? result.length : reply;
      result.splice(index, 0, { row: first, members, work: true, footerSeq: first.seqStart });
    }
    start = i;
  }
  return result;
}

function category(display: ReturnType<typeof toolDisplay>, item: TimelineItem) {
  if (item.type === "reasoning") return "Other";
  if (["read", "write", "edit"].includes(display.kind)) return "Files";
  if (display.kind === "shell") return "Commands";
  if (display.kind === "sub_agent") return "Agent";
  if (display.kind === "fetch" || display.icon === "globe" || /web_?search/i.test(String(item.name))) return "Web";
  return display.kind === "search" ? "Search" : "Other";
}

function changeText(item: TimelineItem) {
  const diff = editDiff(item);
  if (diff || fileTool(item)?.kind !== "write") return diff;
  const d = (item.detail ?? {}) as { content?: string; input?: { content?: string } };
  const text = d.content ?? d.input?.content;
  return text ? String(text).replace(/\n$/, "").split("\n").map(line => "+" + line).join("\n") : "";
}

interface EditedFile {
  path: string;
  label: string;
  calls: number;
  add: number;
  del: number;
  items: TimelineItem[];
}
export function fileDiff(file: EditedFile) {
  return file.items.map(changeText).filter(Boolean).join("\n@@\n");
}

const changes = new WeakMap<TimelineItem, ReturnType<typeof diffStats>>();

export function turnWork(rows: TimelineRow[], cwd: string) {
  const files = new Map<string, EditedFile>();
  const counts = new Map<string, number>();
  let add = 0, del = 0, calls = 0, running = false;
  const steps = rows.map((row, index) => {
    const item = row.item;
    const display = displayFor(item);
    const group = category(display, item);
    counts.set(group, (counts.get(group) ?? 0) + 1);
    if (item.type === "tool_call") {
      calls++;
      running ||= toolStatus(item) === "running";
      const file = fileTool(item);
      if (file && file.kind !== "read" && toolStatus(item) !== "running") {
        const path = normalizeToolPath(file.path, cwd) ?? file.path;
        const entry: EditedFile = files.get(path) ?? { path, label: stripCwd(path, cwd), calls: 0, add: 0, del: 0, items: [] };
        entry.calls++;
        entry.items.push(item);
        let stats = changes.get(item);
        if (!stats) {
          stats = diffStats(changeText(item));
          changes.set(item, stats);
        }
        entry.add += stats.add;
        entry.del += stats.del;
        add += stats.add;
        del += stats.del;
        files.set(path, entry);
      }
    }
    return { row, index, group, label: item.type === "reasoning" ? "Reasoning" : [display.name, stripCwd(display.summary, cwd), display.meta].filter(Boolean).join(" · ") };
  });
  const filters = ["All", ...["Files", "Commands", "Search", "Web", "Agent", "Other"].filter(key => counts.has(key))];
  return { steps, calls, running, files: [...files.values()], add, del, filters, counts,
    title: [...counts].map(([key, n]) => key + ": " + n).join(" · ") };
}
