import { markdownLines, type MarkdownLine } from "./markdown-structure.ts";
import { fileReferenceHref, parseLineRange, type FileLinkContext, type LineRange } from "./timeline-display.ts";

export interface FileCitation {
  path: string;
  range?: LineRange;
  label: string;
}
export interface CodeComment {
  type: "code-comment";
  title: string;
  file: FileCitation;
  body: string;
}
export interface Writing {
  type: "writing";
  kind: string;
  title: string;
  tones: { label: string; body: string }[];
}
export interface Followups {
  type: "followups";
  items: { label: string; prompt: string }[];
}
export type CodexBlock = CodeComment | Writing | Followups | { type: "file"; file: FileCitation; badge: string };

const WRITING_KINDS = new Map(Object.entries({ document: "Document", doc: "Document", email: "Email", message: "Message", social: "Social post", "social-post": "Social post" }));
const HEADER = /^ {0,3}(:{2,3}(?:file|visualization)|:codex-file-citation|::code-comment|:::writing|:::followups|:{1,2}followup)(?=[\s{]|$)[ \t]*(.*)$/;
const FOLLOWUP = /^ {0,3}(?:[-*+]\s+)?:{1,3}followup\s*(\{.*\})\s*$/;

/** Codex uses quoted text and sometimes bare numeric fields (start=7, priority=2). */
function attributes(source: string): Record<string, string> | null {
  const attrs: Record<string, string> = Object.create(null);
  if (!source) return attrs;
  if (!source.startsWith("{") || !source.endsWith("}")) return null;
  const value = source.slice(1, -1);
  const pair = /\s*([\w-]+)\s*=\s*("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|-?\d+(?:\.\d+)?|true|false)(?=\s|$)/y;
  let pos = 0;
  while (pos < value.length) {
    pair.lastIndex = pos;
    const match = pair.exec(value);
    if (!match) return value.slice(pos).trim() ? null : attrs;
    const literal = match[2];
    try {
      attrs[match[1]] = literal.startsWith('"') ? JSON.parse(literal)
        : literal.startsWith("'") ? literal.slice(1, -1).replace(/\\(['\\])/g, "$1") : literal;
    } catch {
      return null;
    }
    pos = pair.lastIndex;
  }
  return attrs;
}

function citation(attrs: Record<string, string>): FileCitation | null {
  const path = (attrs.path ?? attrs.file)?.trim().replace(/[\ud800-\udfff]/gu, "\ufffd");
  if (!path || /[\0\r\n]/.test(path)) return null;
  const first = attrs.line ?? attrs.start_line ?? attrs["start-line"] ?? attrs.line_start ?? attrs.start;
  const last = attrs.end_line ?? attrs["end-line"] ?? attrs.line_end ?? attrs.end;
  const range = parseLineRange(first && last ? `${first}-${last}` : first);
  const name = path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
  return { path, range, label: attrs.label?.trim() || name };
}

function followup(attrs: Record<string, string> | null) {
  const prompt = attrs?.prompt?.trim();
  return prompt ? { label: attrs?.label?.trim() || prompt, prompt } : null;
}

function writingTones(lines: MarkdownLine[], from: number, to: number, source: string) {
  const tones: Writing["tones"] = [];
  let label = "Default";
  let start = lines[from]?.start ?? source.length;
  const push = (end: number) => {
    const body = source.slice(start, end).trim();
    if (body) tones.push({ label, body });
  };
  for (let i = from; i < to; i++) {
    const line = lines[i];
    const tone = !line.fenced && /^ {0,3}---tone[ \t]+(.+?)\s*$/.exec(line.text);
    if (!tone) continue;
    push(line.start);
    label = tone[1];
    start = line.end;
  }
  push(lines[to].start);
  return tones;
}

export function codexBlockAt(source: string, lines: MarkdownLine[], index: number): { end: number; item: CodexBlock } | null {
  const visual = /^\s*\uE200visualize\uE202(.+)\uE201\s*$/.exec(lines[index].text);
  if (visual) {
    try {
      const path = JSON.parse(visual[1]).path;
      if (typeof path !== "string" || !/^(\/|[a-z]:[\\/]).+\.html$/i.test(path)) return null;
      const file = citation({ path });
      return file && { end: index, item: { type: "file", file, badge: "HTML" } };
    } catch { return null; }
  }
  const header = HEADER.exec(lines[index].text);
  if (!header) return null;
  const attrs = attributes(header[2].trim());
  if (!attrs) return null;
  if (header[1] === ":followup" || header[1] === "::followup") {
    const item = followup(attrs);
    return item && { end: index, item: { type: "followups", items: [item] } };
  }
  if (/file|visualization/.test(header[1])) {
    if (header[1] === ":codex-file-citation" && attrs.purpose !== "output") return null;
    const file = citation(attrs);
    if (!file || /^(?![a-z]:[\\/])[a-z][\w+.-]*:|^[/\\]{2}/i.test(file.path)) return null;
    let end = index;
    if (header[1].startsWith(":::")) {
      for (let i = index + 1; i < lines.length; i++) {
        if (lines[i].fenced) continue;
        if (lines[i].text.trim() === ":::") { end = i; break; }
        if (HEADER.test(lines[i].text)) break;
      }
    } else if (lines[index + 1]?.text.trim() === "::") end++;
    return { end, item: { type: "file", file, badge: [attrs.type ?? attrs.mime, attrs.size].filter(Boolean).join(" · ") } };
  }
  const comment = header[1] === "::code-comment";
  const file = comment ? citation(attrs) : null;
  if (comment && !file) return null;
  const title = attrs.title?.trim() ?? "";
  if (file && attrs.body !== undefined) {
    const next = lines[index + 1];
    const end = next && !next.fenced && /^ {0,3}::\s*$/.test(next.text) ? index + 1 : index;
    return { end, item: { type: "code-comment", file, title, body: attrs.body.trim() } };
  }

  const writing = header[1] === ":::writing";
  for (let end = index + 1; end < lines.length; end++) {
    const line = lines[end];
    if (line.fenced) continue;
    if ((comment ? /^ {0,3}::\s*$/ : /^ {0,3}:::\s*$/).test(line.text)) {
      if (file) return { end, item: { type: "code-comment", file, title, body: source.slice(lines[index].end, line.start).trim() } };
      if (writing) {
        const variant = (attrs.variant || attrs.kind || "").toLowerCase().replace(/[ _]/g, "-");
        const tones = writingTones(lines, index + 1, end, source);
        return tones.length ? { end, item: { type: "writing", kind: WRITING_KINDS.get(variant) ?? "Draft", title, tones } } : null;
      }
      const items: Followups["items"] = [];
      for (let i = index + 1; i < end; i++) {
        if (!lines[i].text.trim()) continue;
        const match = !lines[i].fenced && FOLLOWUP.exec(lines[i].text);
        const item = match && followup(attributes(match[1]));
        if (!item) return null;
        items.push(item);
      }
      return items.length ? { end, item: { type: "followups", items } } : null;
    }
    // Do not swallow another block that started after an unfinished one.
    const next = HEADER.exec(line.text)?.[1];
    if (next === header[1] || (!comment && !writing && next && !/^:{1,2}followup$/.test(next))) return null;
  }
  return null;
}

const INLINE_CITATION = /(?<![\w\\:]):codex-file-citation\s*\{(?:[^"'\r\n}]|"(?:[^"\\\r\n]|\\.)*"|'(?:[^'\\\r\n]|\\.)*')*\}/g;
export const CITATION_TITLE_PREFIX = "Codex file citation:";
export function citationHref(file: FileCitation, context?: FileLinkContext) {
  return fileReferenceHref(file.path, file.range, context);
}

/** Replace complete citations in prose only, without splitting an inline paragraph. */
export function rewriteCodexCitations(source: string, context?: FileLinkContext): string {
  if (!source.includes(":codex-file-citation")) return source;
  const transform = (text: string) => {
    // Hold existing links and code spans. A citation that is a Markdown label or URL is literal.
    const protectedInline = /(`+)[\s\S]*?[^`]\1(?!`)|!?\[[^\]\n]*\]\([^\n]*?\)|^ {4}[^\n]*|^\t[^\n]*/gm;
    const replace = (prose: string) => prose.replace(INLINE_CITATION, (match) => {
      const attrs = attributes(match.slice(match.indexOf("{")));
      const file = attrs && citation(attrs);
      if (!file) return match;
      const label = file.label.replace(/[[\]`*_~<>\r\n\\]/g, (char) => ({ "[": "［", "]": "］", "<": "‹", ">": "›", "\n": " ", "\r": " " })[char] ?? "");
      const name = (label || "File") + (file.range ? `:${file.range.line}${file.range.end ? `–${file.range.end}` : ""}` : "");
      return `[${name}](${citationHref(file, context)} "${CITATION_TITLE_PREFIX} ${name.replaceAll('"', "'")}")`;
    });
    const parts: string[] = [];
    let start = 0;
    for (const match of text.matchAll(protectedInline)) {
      parts.push(replace(text.slice(start, match.index)), match[0]);
      start = match.index + match[0].length;
    }
    return parts.join("") + replace(text.slice(start));
  };
  const parts: string[] = [];
  let start = 0;
  for (const line of markdownLines(source)) {
    if (!line.fenced) continue;
    if (line.start > start) parts.push(transform(source.slice(start, line.start)));
    parts.push(source.slice(line.start, line.end));
    start = line.end;
  }
  return parts.join("") + transform(source.slice(start));
}

export function draftCounts(text: string): { words: number; cjk: number } {
  const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu;
  return {
    cjk: (text.match(cjk) ?? []).length,
    words: (text.replace(cjk, " ").match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu) ?? []).length,
  };
}

export function mailHref(draft: string, title = "") {
  let to = "", subject = title;
  const body = draft.replace(/^(?:(?:To|Subject):[^\r\n]*\r?\n?)+/i, headers => {
    for (const line of headers.trim().split(/\r?\n/)) {
      const value = line.slice(line.indexOf(":") + 1).trim();
      if (/^to:/i.test(line)) to = value;
      else subject = value;
    }
    return "";
  }).trimStart();
  if (to && !/^[\w.+-]+@[\w.-]+$/.test(to) || /[\r\n]/.test(subject)) return "";
  const encode = (s: string) => encodeURIComponent(s.replace(/[\ud800-\udfff]/gu, "\ufffd"));
  return 'mailto:' + to + '?subject=' + encode(subject) + '&body=' + encode(body);
}
