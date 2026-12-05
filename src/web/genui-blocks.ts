import type { MarkdownLine } from "./markdown-structure.ts";

export interface GenUiBlock {
  type: "genui";
  title: string;
  code: string;
  closed: boolean;
}

const APP_INFO = /^app(?:\s+([\s\S]*))?$/i;

function parseTitle(rawMeta: string): string {
  const meta = rawMeta.trim();
  if (!meta) return "";
  const attr = /\btitle\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(meta);
  if (attr) return (attr[1] ?? attr[2] ?? "").trim().slice(0, 120);
  // Bare trailing title: ```app Latency Simulator
  if (!/^[\w-]+\s*=/.test(meta)) return meta.slice(0, 120);
  return "";
}

/** Recognizes a top-level ```app ... fenced block (closed or still streaming). */
export function genUiBlockAt(source: string, lines: MarkdownLine[], index: number): { end: number; item: GenUiBlock } | null {
  const open = lines[index]?.fenceOpen;
  if (!open) return null;
  const match = APP_INFO.exec(open.info);
  if (!match) return null;

  const title = parseTitle(match[1] ?? "");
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
  return { end, item: { type: "genui", title, code, closed } };
}
