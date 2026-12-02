import { reasoningHeadline } from "./timeline-display.ts";

export interface ReasoningSection {
  title?: string;
  body: string;
}

function* reasoningLines(text: string) {
  let fence = "";
  for (const line of text.split(/\r?\n/)) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = "";
      yield { line, inFence: true };
      continue;
    }
    if (marker) fence = marker[1];
    const title = /^ {0,3}#{1,6}[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/.exec(line)?.[1]
      ?? /^ {0,3}\*\*([^*]+)\*\*[ \t]*$/.exec(line)?.[1];
    yield { line, inFence: !!marker, title: title?.trim() };
  }
}

/** Keep prose paragraphs as written; only real headings start named sections. */
export function parseReasoning(text: string): ReasoningSection[] {
  const sections: ReasoningSection[] = [];
  let title: string | undefined, lines: string[] = [];
  const flush = () => {
    const body = lines.join("\n").trim();
    if (title || body) sections.push(title ? { title, body } : { body });
    lines = [];
  };
  for (const part of reasoningLines(text)) {
    if (part.title) {
      flush();
      title = part.title;
    } else lines.push(part.line);
  }
  flush();
  if (sections.some((section) => section.title)) return sections;
  const paragraphs: ReasoningSection[] = [];
  for (const { line, inFence } of reasoningLines(text)) {
    if (!line.trim() && !inFence) {
      if (lines.length) paragraphs.push({ body: lines.join("\n").trim() });
      lines = [];
    } else lines.push(line);
  }
  if (lines.length) paragraphs.push({ body: lines.join("\n").trim() });
  return paragraphs;
}

export function liveHeadline(text: string, streaming: boolean): string {
  if (!streaming) return reasoningHeadline(text);
  let latestTitle = "", latestLine = "";
  for (const { line, title } of reasoningLines(text)) {
    if (title) latestTitle = title;
    if (line.trim()) latestLine = line;
  }
  return reasoningHeadline(latestTitle || latestLine);
}

/** Fold at the first of the line/character limits, without splitting Unicode pairs. */
export function reasoningPreview(body: string): string {
  let end = Math.min(body.length, 1200);
  let lines = 1;
  for (let i = 0; i < end; i++) {
    if (body[i] === "\n" && ++lines > 18) { end = i; break; }
  }
  if (end < body.length && /[\uD800-\uDBFF]/.test(body[end - 1] ?? "")) end--;
  return body.slice(0, end);
}
