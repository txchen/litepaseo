import { markdownLines, type MarkdownLine } from "./markdown-structure.ts";

const LABELS = {
  "system-notice": "System notice",
  "task-notification": "Task notification",
  irc: "IRC",
  "paseo-system": "Paseo",
} as const;
type SystemTag = keyof typeof LABELS;
const OPEN = / {0,3}<(system-notice|task-notification|irc|paseo-system)(?=[\s>])((?:\s+[\w:.-]+\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*>/y;
const PREFIX = /^ {0,3}<(system-notice|task-notification|irc|paseo-system)(?=[\s>]|$)/;
const METADATA: [string, string[]][] = [
  ["Kind", ["kind"]],
  ["Agent", ["agent", "agent-name", "source-agent-title", "agent-id", "source-agent-id", "from", "sender"]],
  ["Status", ["status"]],
  ["Duration", ["duration"]],
  ["Event", ["event"]],
  ["Channel", ["channel"]],
  ["Task", ["task-id"]],
  ["Output", ["output-file"]],
];
const NESTED = /<(kind|agent|agent-name|agent-id|status|duration|title|event|channel|summary|task-id|output-file|from|sender)>([^<]*)<\/\1>/g;

export interface SystemEnvelope {
  type: "system";
  label: string;
  title: string;
  metadata: { label: string; value: string }[];
  body: string;
}

function xmlText(text: string) {
  const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", apos: "'", quot: '"' };
  return text.replace(/&(amp|lt|gt|apos|quot|#x[\da-f]+|#\d+);/gi, (match, name: string) => {
    if (name[0] !== "#") return entities[name] ?? match;
    const hex = name[1]?.toLowerCase() === "x";
    const cp = parseInt(name.slice(hex ? 2 : 1), hex ? 16 : 10);
    return cp > 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff) ? String.fromCodePoint(cp) : "\ufffd";
  });
}
const short = (text: string) => xmlText(text).trim().replace(/\s+/g, " ").slice(0, 240);

/** Recognize only known, standalone, closed envelopes; leave arbitrary XML to Markdown. */
export function systemEnvelopeAt(source: string, lines: MarkdownLine[], index: number): { end: number; item: SystemEnvelope } | null {
  if (!PREFIX.test(lines[index].text)) return null;
  OPEN.lastIndex = lines[index].start;
  const opening = OPEN.exec(source);
  if (!opening) return null;
  const tag = opening[1] as SystemTag;
  const from = OPEN.lastIndex;
  const close = new RegExp("</" + tag + ">\\s*$");
  for (let i = index; i < lines.length; i++) {
    const line = lines[i];
    if (line.fenced || line.end < from) continue;
    if (i !== index && line.start >= from && PREFIX.test(line.text)) return null;
    const found = close.exec(line.text);
    if (!found || line.start + found.index < from) continue;
    const fields = new Map<string, string>();
    for (const match of opening[2].matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g))
      fields.set(match[1].toLowerCase().replaceAll("_", "-"), match[2] ?? match[3]);
    let body = source.slice(from, line.start + found.index).trim();
    const stripFields = (text: string) => text.replace(NESTED, (_tag, key: string, content: string) => {
      if (!fields.has(key)) fields.set(key, content);
      return "";
    });
    let proseStart = 0;
    const parts: string[] = [];
    for (const { start, end, fenced } of markdownLines(body)) {
      if (!fenced) continue;
      if (start > proseStart) parts.push(stripFields(body.slice(proseStart, start)));
      parts.push(body.slice(start, end));
      proseStart = end;
    }
    parts.push(stripFields(body.slice(proseStart)));
    body = parts.join("").trim();
    body = body.replace(/^<(body|message|result|output|details)>\s*([\s\S]*?)\s*<\/\1>$/, "$2");
    const summary = fields.get("summary")?.trim() ?? "";
    const title = short(fields.get("title") || summary);
    if (summary && fields.get("title") && short(summary) !== title) body = [summary, body].filter(Boolean).join("\n\n");
    const metadata = METADATA.flatMap(([label, keys]) => {
      const value = short(keys.map((key) => fields.get(key)).find(Boolean) ?? "");
      return value ? [{ label, value }] : [];
    });
    return { end: i, item: { type: "system", label: LABELS[tag], title, metadata, body: xmlText(body).trim() } };
  }
  return null;
}
