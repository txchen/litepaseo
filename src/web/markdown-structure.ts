export interface MarkdownLine {
  text: string;
  start: number;
  end: number;
  fenced: boolean;
}

/** Offsets are into the original Markdown, so untouched segments keep their exact whitespace. */
export function markdownLines(source: string): MarkdownLine[] {
  let offset = 0;
  let fence: { marker: string; quotes: number } | undefined;
  return source.split(/(?<=\n)/).map((raw) => {
    const text = raw.replace(/\r?\n$/, "");
    const prefix = /^\s*(?:>\s*)*/.exec(text)![0];
    const quotes = prefix.split(">").length - 1;
    if (fence && quotes < fence.quotes) fence = undefined;
    const afterQuotes = text.slice(prefix.length);
    let fenced = !!fence;
    if (fence) {
      const closer = quotes === fence.quotes ? /^(`{3,}|~{3,})[ \t]*$/.exec(afterQuotes) : null;
      if (closer && closer[1][0] === fence.marker[0] && closer[1].length >= fence.marker.length) fence = undefined;
    } else {
      const opener = /^(?:(?:[-+*]|\d+[.)])\s+)?(`{3,}|~{3,})(.*)$/.exec(afterQuotes);
      if (opener && (opener[1][0] !== "`" || !opener[2].includes("`"))) {
        fence = { marker: opener[1], quotes };
        fenced = true;
      }
    }
    const start = offset;
    offset += raw.length;
    return { text, start, end: offset, fenced };
  });
}
