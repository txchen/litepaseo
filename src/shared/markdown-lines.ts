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

/** CommonMark leading indentation in columns, expanding tabs to 4-column stops. */
function indentColumns(text: string, startCol = 0): number {
  let col = startCol;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === " ") col++;
    else if (ch === "\t") col += 4 - (col % 4);
    else break;
  }
  return col;
}

/** Offsets are into the original Markdown, so untouched segments keep their exact whitespace. */
export function markdownLines(source: string): MarkdownLine[] {
  let offset = 0;
  let fence: { marker: string; quotes: number; baseIndent: number; topLevel: boolean } | undefined;
  const listIndents: { quotes: number; indent: number }[] = [];
  return source.split(/(?<=\n)/).map((raw) => {
    const text = raw.replace(/\r?\n$/, "");
    const quoteMatch = /^(?:[ \t]*> ?)+/.exec(text);
    const quotes = quoteMatch ? quoteMatch[0].split(">").length - 1 : 0;
    const afterQuotes = quoteMatch ? text.slice(quoteMatch[0].length) : text;
    const nonBlank = afterQuotes.trim().length > 0;
    const lineIndent = indentColumns(afterQuotes);
    if (fence && (quotes < fence.quotes || (fence.baseIndent > 0 && quotes === fence.quotes && nonBlank && lineIndent < fence.baseIndent))) {
      fence = undefined;
    }
    while (listIndents.length && listIndents[listIndents.length - 1].quotes > quotes) listIndents.pop();
    let fenced = !!fence;
    let fenceOpen: { marker: string; info: string } | undefined;
    let fenceClose = false;
    if (fence) {
      const closer = quotes === fence.quotes ? /^([ \t]*)(`{3,}|~{3,})[ \t]*$/.exec(afterQuotes) : null;
      const closerIndent = closer ? indentColumns(closer[1]) : -1;
      if (
        closer
        && closerIndent >= fence.baseIndent
        && closerIndent <= fence.baseIndent + 3
        && closer[2][0] === fence.marker[0]
        && closer[2].length >= fence.marker.length
      ) {
        if (fence.topLevel) fenceClose = true;
        fence = undefined;
      }
    } else {
      if (nonBlank) {
        while (
          listIndents.length
          && listIndents[listIndents.length - 1].quotes === quotes
          && lineIndent < listIndents[listIndents.length - 1].indent
        ) {
          listIndents.pop();
        }
      }
      const activeList = listIndents.findLast((entry) => entry.quotes === quotes && lineIndent >= entry.indent);
      const parentIndent = activeList?.indent ?? 0;
      const withinContainer = lineIndent - parentIndent <= 3;
      const opener = withinContainer ? /^([ \t]*)(?:((?:[-+*]|\d+[.)])[ \t]+))?(`{3,}|~{3,})(.*)$/.exec(afterQuotes) : null;
      if (opener && (opener[3][0] !== "`" || !opener[4].includes("`"))) {
        const containerIndent = opener[2]
          ? indentColumns(opener[2].replace(/^[^ \t]+/, ""), lineIndent + opener[2].match(/^[^ \t]+/)![0].length)
          : parentIndent;
        if (opener[2]) listIndents.push({ quotes, indent: containerIndent });
        const topLevel = quotes === 0 && containerIndent === 0;
        fence = { marker: opener[3], quotes, baseIndent: containerIndent, topLevel };
        fenced = true;
        if (topLevel) fenceOpen = { marker: opener[3], info: opener[4].trim() };
      } else if (withinContainer) {
        const listStart = /^([ \t]*)((?:[-+*]|\d+[.)]))([ \t]+)/.exec(afterQuotes);
        if (listStart) listIndents.push({ quotes, indent: indentColumns(listStart[3], lineIndent + listStart[2].length) });
      }
    }
    const start = offset;
    offset += raw.length;
    return { text, start, end: offset, fenced, ...(fenceOpen ? { fenceOpen } : {}), ...(fenceClose ? { fenceClose } : {}) };
  });
}
