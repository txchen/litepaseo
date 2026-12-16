import type { TimelineItem } from "../shared/wire.ts";
import { stepsOf, editDiff, normalizeToolPath, toolExitCode, toolImagePath, toolOutput } from "./timeline-display.ts";

const MAX_DETAIL = 20_000;
const MAX_DIFF_LINES = 600;
export const clipDetail = (text: string) => text.length > MAX_DETAIL ? text.slice(0, MAX_DETAIL) + "\n… (truncated)" : text;

export function toolContent(item: TimelineItem, kind: string, base = "", cwd = "", panel = false) {
  const d = (item.detail ?? {}) as Record<string, any>;
  const diff = editDiff(item);
  const lines = diff ? diff.split("\n") : [];
  const command = kind === "shell" ? String(d.command ?? d.input?.command ?? d.input?.cmd ?? "") : "";
  const output = toolOutput(item);
  const input = kind !== "shell" && d.type === "unknown" && d.input != null ? JSON.stringify(d.input, null, 2) : "";
  const error = item.error ? typeof item.error === "string" ? item.error : JSON.stringify(item.error, null, 2) : "";
  const exitCode = toolExitCode(d);
  const structured = kind === "question" || kind === "steps" ? item : undefined;
  const rawPath = toolImagePath(item);
  const imagePath = rawPath ? normalizeToolPath(rawPath, cwd) : null;
  const image = imagePath && base ? `${base}/image?path=${encodeURIComponent(imagePath)}${/\.svg$/i.test(imagePath) ? "&preview=1" : ""}` : "";
  return {
    structured,
    steps: kind === "steps" ? stepsOf(item) : [],
    command: clipDetail(command),
    diff: lines.slice(0, MAX_DIFF_LINES).map((text) => ({
      text,
      kind: text.startsWith("@@") ? "hunk" : text.startsWith("+") && !text.startsWith("+++ ") ? "add" : text.startsWith("-") && !text.startsWith("--- ") ? "del" : "",
    })),
    diffMore: Math.max(0, lines.length - MAX_DIFF_LINES),
    output: panel && output.length > MAX_DETAIL ? "… (earlier output omitted)\n" + output.slice(-MAX_DETAIL) : clipDetail(output),
    input: clipDetail(input),
    error: clipDetail(error),
    exitCode, image, imagePath,
    get copyText() {
      const parts = [command, diff, input, output, error, exitCode !== null && !error ? `exit ${exitCode}` : ""].filter(Boolean);
      return parts.join("\n\n") || imagePath || (structured ? JSON.stringify(structured, null, 2) : "");
    },
  };
}

export interface TodoEntry { id?: string; text: string; completed: boolean; status?: string; blockerReason?: string; phaseName?: string }
const cleanText = (value: unknown) => typeof value === "string" && value.trim() ? value.trim() : undefined;
export function todoContent(item: TimelineItem) {
  const items: TodoEntry[] = [];
  for (const value of Array.isArray(item.items) ? item.items : []) {
    if (!value || typeof value !== "object") continue;
    const text = cleanText(value.text);
    if (!text) continue;
    const status = cleanText(value.status);
    items.push({
      id: cleanText(value.id), text, status,
      completed: value.completed === true || status === "completed",
      blockerReason: cleanText(value.blockerReason), phaseName: cleanText(value.phaseName),
    });
  }
  const completed = items.filter((t) => t.completed).length;
  const title = cleanText(item.phaseName) ?? cleanText(item.stageTitle) ?? "Plan";
  return { items, completed, title };
}
export function todoText(todo: ReturnType<typeof todoContent>) {
  return [todo.title, ...todo.items.map((t) =>
    `- [${t.completed ? "x" : " "}] ${t.phaseName ? t.phaseName + ": " : ""}${t.text}${t.status ? " (" + t.status.replaceAll("_", " ") + ")" : ""}${t.blockerReason ? " — " + t.blockerReason : ""}`
  )].join("\n");
}
