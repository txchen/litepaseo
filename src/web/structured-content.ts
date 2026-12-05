import { codexBlockAt, type CodexBlock } from "./codex-blocks.ts";
import { genUiBlockAt, type GenUiBlock } from "./genui-blocks.ts";
import { markdownLines } from "./markdown-structure.ts";
import { systemEnvelopeAt, type SystemEnvelope } from "./system-envelopes.ts";

export type AssistantSegment = { type: "markdown"; text: string } | CodexBlock | SystemEnvelope | GenUiBlock;
export type UserSegment = { type: "text"; text: string } | SystemEnvelope;
const SYSTEM_TAG = /(?:^|\n) {0,3}<(?:system-notice|task-notification|irc|paseo-system)(?=[\s>])/;
const BLOCK = /(?:^|\n) {0,3}(?:<(?:system-notice|task-notification|irc|paseo-system)(?=[\s>])|::code-comment|:::writing|:{1,3}followups?(?=[\s{]|$)|(?:`{3,}|~{3,})[ \t]*app(?=[ \t\r\n]|$))/i;

/** Recognizes complete system envelopes delivered as user messages (e.g. Paseo subagent notifications). */
export function splitUserSystemEnvelopes(source: string): UserSegment[] | null {
  if (!SYSTEM_TAG.test(source)) return null;
  const lines = markdownLines(source);
  let result: UserSegment[] | null = null;
  let start = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.fenced) continue;
    const block = systemEnvelopeAt(source, lines, i);
    if (!block) continue;
    result ??= [];
    const text = source.slice(start, line.start);
    if (text.trim()) result.push({ type: "text", text: text.trim() });
    result.push(block.item);
    i = block.end;
    start = lines[i].end;
  }
  if (result && source.slice(start).trim()) result.push({ type: "text", text: source.slice(start).trim() });
  return result;
}

/** Extracts user-written plain text from a message that may carry trailing/leading system envelopes. */
export function plainUserMessageText(source: string): string {
  const segments = splitUserSystemEnvelopes(source);
  if (!segments) return source;
  const plain = segments.filter((s) => s.type === "text").map((s) => s.text).join("\n\n").trim();
  return plain || source;
}

/** Null is the normal Markdown path: no line tokenizing, segment objects or extra renderers. */
export function splitAssistantContent(source: string): AssistantSegment[] | null {
  if (!BLOCK.test(source)) return null;
  const lines = markdownLines(source);
  let result: AssistantSegment[] | null = null;
  let start = 0;
  let incompleteFollowups = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.fenced) {
      if (line.fenceOpen) {
        const genui = genUiBlockAt(source, lines, i);
        if (genui) {
          result ??= [];
          const text = source.slice(start, line.start);
          if (text.trim()) result.push({ type: "markdown", text });
          result.push(genui.item);
          i = genui.end;
          start = lines[i].end;
        }
      }
      continue;
    }
    if (incompleteFollowups && /^ {0,3}(?:[-+*]\s+)?:{1,3}followup(?=[\s{]|$)/.test(line.text)) continue;
    if (line.text.trim()) incompleteFollowups = false;
    const block = systemEnvelopeAt(source, lines, i) ?? codexBlockAt(source, lines, i);
    if (!block) {
      // Children of a still-streaming followups container are not standalone buttons.
      if (/^ {0,3}:::followups(?=[\s{]|$)/.test(line.text)) incompleteFollowups = true;
      continue;
    }
    result ??= [];
    const text = source.slice(start, line.start);
    if (text.trim()) result.push({ type: "markdown", text });
    result.push(block.item);
    i = block.end;
    start = lines[i].end;
  }
  if (result && source.slice(start).trim()) result.push({ type: "markdown", text: source.slice(start) });
  return result;
}
