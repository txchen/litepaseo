import { markdownLines } from "./markdown-lines.ts";

export const UPDATE_HEADER = "[LitePaseo Dispatch Update]";
export const CHECKIN_HEADER = "[LitePaseo Dispatch Check-in]";
export const EVENT_HEADER = "[LitePaseo Dispatch Event]";
export const DESTINATION_RE = /^host:\s*(.+?)\s*\|\s*project:\s*(.+?)\s*\|\s*workspace:\s*(\S+)\s*\|\s*agent:\s*(\S+)\s*$/;
const EVENT_LINE = /^event:\s*([\w-]+)$/;

/** User callbacks may be truncated in a projected timeline. */
export function hasDispatchHeader(source: string): boolean {
  return source.startsWith(UPDATE_HEADER) || source.startsWith(CHECKIN_HEADER) || source.startsWith(EVENT_HEADER);
}

export function dispatchWakeup(id: string): string {
  return `${EVENT_HEADER}\nevent: ${id}\nRun: node .local/bin/lpbot.mjs event ${id}`;
}

export function dispatchEventId(source: string): string | undefined {
  if (!source.startsWith(EVENT_HEADER)) return;
  const [header, line] = source.split(/\r?\n/, 2);
  return header.trim() === EVENT_HEADER ? EVENT_LINE.exec(line?.trim() ?? "")?.[1] : undefined;
}

/** A fabricated callback is a turn boundary. Don't let a spoofed end marker in the report restore trusted prose. */
export function splitAssistantDispatch(source: string) {
  if (source.includes("[LitePaseo Dispatch ")) {
    const lines = markdownLines(source);
    for (const [i, line] of lines.entries()) {
      if (line.fenced || /^(?: {4}| *\t| *>)/.test(line.text)) continue;
      const header = line.text.trim();
      if (header !== UPDATE_HEADER && header !== CHECKIN_HEADER && header !== EVENT_HEADER) continue;
      let j = i + 1;
      while (lines[j] && !lines[j].text.trim()) j++;
      const metadata = lines[j]?.text.trim() ?? "";
      // Generated copies sometimes drop part of the destination, but still include the status or report marker.
      const next = lines[j + 1]?.text.trim() ?? "";
      const structured = header === EVENT_HEADER ? EVENT_LINE.test(metadata)
        : DESTINATION_RE.test(metadata) || (/^host:\s*\S/.test(metadata) && /^(?:outcome|elapsed):\s*\S/.test(next))
          || (header === UPDATE_HEADER && /^outcome:\s*\S/.test(metadata) && next.startsWith("--- BEGIN WORKER REPORT"));
      if (!structured) continue;
      return { prose: source.slice(0, line.start).trimEnd(), embeddedProtocol: source.slice(line.start) };
    }
  }
  return { prose: source, embeddedProtocol: "" };
}

/** Suggestions are actionable: reject markers anywhere, even quoted or inline. */
export function containsDispatchProtocol(text: string): boolean {
  return /\[LitePaseo Dispatch (?:Update|Check-in|Event)\]|--- (?:BEGIN|END) WORKER REPORT|\blpbot\.mjs\s+event\b/i.test(text);
}

export interface SuggestionMessage {
  role: "user" | "assistant";
  text: string;
}

export function isCompactCommand(text: string): boolean {
  return /^\/compact(?:\s|$)/i.test(text.trimStart());
}

/** Remove callbacks and /compact maintenance commands before collapsing adjacent Bot summaries or applying limits. */
export function suggestionConversation(messages: readonly SuggestionMessage[]): SuggestionMessage[] {
  const filtered = messages.filter(m => !(m.role === "user" && isCompactCommand(m.text)));
  const result: SuggestionMessage[] = [];
  if (filtered.at(-1)?.role !== "assistant") return result;
  for (const [i, message] of filtered.entries()) {
    const { role } = message;
    if (role === "user" && hasDispatchHeader(message.text.trimStart())) continue;
    const text = role === "assistant" ? splitAssistantDispatch(message.text).prose : message.text;
    if (!text.trim()) {
      if (i === filtered.length - 1) return [];
      continue;
    }
    if (role === "assistant" && result.at(-1)?.role === "assistant") result.pop();
    result.push({ role, text });
  }
  return result;
}
