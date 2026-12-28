import type { MarkdownLine } from "./markdown-structure.ts";

export interface GenUiBlock {
  type: "genui";
  title: string;
  template?: string;
  code: string;
  closed: boolean;
}

const APP_INFO = /^app(?:\s+([\s\S]*))?$/i;

function parseMeta(meta: string) {
  let title: string | undefined;
  let template: string | undefined;
  // Consume whole values so a quoted title can't introduce another attribute.
  for (const match of meta.matchAll(/(?:^|\s)([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|(\S*))/g)) {
    const value = (match[2] ?? match[3] ?? match[4]).trim();
    const key = match[1].toLowerCase();
    if (key === "title") title ??= value;
    if (key === "template") template ??= value.toLowerCase();
  }
  title ??= template === undefined && !/^[\w-]+\s*=/.test(meta) ? meta : "";
  return { title: title.slice(0, 120), ...(template === undefined ? {} : { template }) };
}

export function hasGenUiTemplateFence(text: string) {
  for (const match of text.matchAll(/^ {0,3}(?:`{3,}|~{3,})[ \t]*app[ \t]+([^\r\n]*)/gim)) {
    if (parseMeta(match[1]).template) return true;
  }
  return false;
}

/** Recognizes a top-level ```app ... fenced block (closed or still streaming). */
export function genUiBlockAt(source: string, lines: MarkdownLine[], index: number): { end: number; item: GenUiBlock } | null {
  const open = lines[index]?.fenceOpen;
  if (!open) return null;
  const match = APP_INFO.exec(open.info);
  if (!match) return null;

  const meta = parseMeta(match[1]?.trim() ?? "");
  const bodyStart = lines[index].end;
  let closed = false;
  let end = lines.length - 1;
  let bodyEnd = source.length;
  for (let i = index + 1; i < lines.length; i++) {
    if (lines[i].fenceClose) {
      closed = true;
      end = i;
      bodyEnd = lines[i].start;
      break;
    }
  }
  const code = source.slice(bodyStart, bodyEnd).replace(/\r?\n$/, "");
  return { end, item: { type: "genui", ...meta, code, closed } };
}
