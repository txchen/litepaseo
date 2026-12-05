export interface MarkdownLine {
  text: string;
  start: number;
  end: number;
  fenced: boolean;
  /** Set on a top-level (non-quoted, non-list) opening code fence line. */
  fenceOpen?: { marker: string; info: string };
  /** Set on the closing line of a top-level code fence. */
  fenceClose?: boolean;
}

/** Offsets are into the original Markdown, so untouched segments keep their exact whitespace. */
export function markdownLines(source: string): MarkdownLine[] {
  let offset = 0;
  let fence: { marker: string; quotes: number; topLevel: boolean } | undefined;
  return source.split(/(?<=\n)/).map((raw) => {
    const text = raw.replace(/\r?\n$/, "");
    const prefix = /^\s*(?:>\s*)*/.exec(text)![0];
    const quotes = prefix.split(">").length - 1;
    if (fence && quotes < fence.quotes) fence = undefined;
    const afterQuotes = text.slice(prefix.length);
    let fenced = !!fence;
    let fenceOpen: { marker: string; info: string } | undefined;
    let fenceClose = false;
    if (fence) {
      const closer = quotes === fence.quotes ? /^(`{3,}|~{3,})[ \t]*$/.exec(afterQuotes) : null;
      const topIndentOk = !fence.topLevel || /^ {0,3}(?:`{3,}|~{3,})[ \t]*$/.test(text);
      if (closer && topIndentOk && closer[1][0] === fence.marker[0] && closer[1].length >= fence.marker.length) {
        if (fence.topLevel) fenceClose = true;
        fence = undefined;
      }
    } else {
      const opener = /^(?:(?:[-+*]|\d+[.)])\s+)?(`{3,}|~{3,})(.*)$/.exec(afterQuotes);
      if (opener && (opener[1][0] !== "`" || !opener[2].includes("`"))) {
        const topLevel = quotes === 0 && /^ {0,3}(?:`{3,}|~{3,})/.test(text);
        fence = { marker: opener[1], quotes, topLevel };
        fenced = true;
        if (topLevel) fenceOpen = { marker: opener[1], info: opener[2].trim() };
      }
    }
    const start = offset;
    offset += raw.length;
    return { text, start, end: offset, fenced, ...(fenceOpen ? { fenceOpen } : {}), ...(fenceClose ? { fenceClose } : {}) };
  });
}
