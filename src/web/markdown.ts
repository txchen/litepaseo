/**
 * Escapes all input before emitting HTML, allowing only http(s), mailto, and app-internal
 * session/copy links so the output is safe for v-html.
 */
const ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};
const escape = (text: string) => text.replace(/[&<>"']/g, (c) => ESCAPES[c]);
const UNESCAPES: Record<string, string> = Object.fromEntries(Object.entries(ESCAPES).map(([c, e]) => [e, c]));
const unescape = (text: string) => text.replace(/&(?:amp|lt|gt|quot|#39);/g, (e) => UNESCAPES[e]);

const emphasis = (s: string) =>
  s
    .replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>")
    .replace(/__([^_\n]+)__/g, "<strong>$1</strong>")
    .replace(/(^|[^*\w])\*([^*\s][^*\n]*?)\*(?!\w)/g, "$1<em>$2</em>")
    .replace(/(^|[^_\w])_([^_\s][^_\n]*?)_(?!\w)/g, "$1<em>$2</em>")
    .replace(/~~([^~\n]+)~~/g, "<del>$1</del>");
/** Stands in for a finished tag; NUL is stripped from the input, so it cannot be forged. */
const TOKEN = /\u0000(\d+)\u0000/g;

function safeUrl(url: string, allowAppLinks: boolean) {
  const trimmed = url.trim();
  if (/^mailto:/i.test(trimmed)) return trimmed;
  if (!/^https?:\/\//i.test(trimmed)) return null;
  if (!allowAppLinks) {
    try {
      const parsed = new URL(trimmed);
      const origin = typeof globalThis.location?.origin === "string" ? globalThis.location.origin : "";
      if (origin && parsed.origin === origin) return null;
    } catch {
      return null;
    }
  }
  return trimmed;
}
/** This app's own file links (see rewriteFileLinks): handled in-page, not opened in a new tab. */
const appLink = (url: string) => /^(\/\?session=|#litepaseo-copy-path=)/.test(url);

export interface RenderMarkdownOptions {
  /** Allow app-internal file links and host image paths (disable for untrusted foreign-workspace text). */
  allowAppLinks?: boolean;
}

function inline(text: string, allowAppLinks: boolean): string {
  // Split out code spans first so their content is never formatted.
  const parts = text.split(/(`+)([\s\S]*?[^`])\1(?!`)/);
  let out = "";
  for (let i = 0; i < parts.length; i++) {
    if (i % 3 === 2) {
      out += `<code>${escape(parts[i].replace(/^ (.*) $/, "$1"))}</code>`;
      continue;
    }
    if (i % 3 === 1) continue;
    // Each finished tag is set aside before the next pass, so later passes (autolinks, emphasis)
    // never rewrite a URL, title or alt text inside one, nor break out of its quotes.
    const held: string[] = [];
    const hold = (html: string) => `\u0000${held.push(html) - 1}\u0000`;
    const restore = (html: string): string => html.replace(TOKEN, (_m, n: string) => restore(held[Number(n)]!));
    let s = escape(parts[i].replace(/\u0000/g, ""));
    // Only images served by this app (rewritten local references); remote images stay links.
    if (allowAppLinks) {
      s = s.replace(/!\[([^\]]*)\]\((\/api\/hosts\/[^)\s]+)\)/g, (_m, alt: string, src: string) =>
        hold(`<img src="${src}" alt="${alt}" loading="lazy" decoding="async">`));
    }
    s = s.replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+&quot;((?:(?!&quot;).)*)&quot;)?\)/g, (match, label: string, href: string, title?: string) => {
      // Never place a held tag placeholder inside an HTML attribute (href/title).
      if (href.includes("\u0000") || title?.includes("\u0000")) return match;
      const raw = unescape(href);
      const titled = title ? ` title="${title}"` : "";
      if (allowAppLinks && appLink(raw)) return hold(`<a href="${escape(raw)}"${titled}>${emphasis(label)}</a>`);
      const url = safeUrl(raw, allowAppLinks);
      return url
        ? hold(`<a href="${escape(url)}"${titled} target="_blank" rel="noopener noreferrer">${emphasis(label)}</a>`)
        : match;
    });
    s = s.replace(
      /(^|[\s(])(https?:\/\/[^\s<)\u0000]+[^\s<).,;:!?'"\u0000])/g,
      (match, lead: string, url: string) =>
        safeUrl(unescape(url), allowAppLinks)
          ? `${lead}${hold(`<a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`)}`
          : match,
    );
    out += restore(emphasis(s));
  }
  return out;
}

const isTableDivider = (line: string) => /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(line) && line.includes("|");
const cells = (line: string, allowAppLinks: boolean) =>
  line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => inline(cell.trim(), allowAppLinks));

export function backtickFence(text: string, minimum: number): string {
  let length = minimum;
  for (const match of text.matchAll(/`+/g)) length = Math.max(length, match[0].length + 1);
  return "`".repeat(length);
}

export function renderMarkdown(source: string, options?: RenderMarkdownOptions): string {
  const allowAppLinks = options?.allowAppLinks ?? true;
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const html: string[] = [];
  let paragraph: string[] = [];
  const flush = () => {
    if (paragraph.length) html.push(`<p>${paragraph.map((line) => inline(line, allowAppLinks)).join("<br>")}</p>`);
    paragraph = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fence = /^(\s*)(```+|~~~+)\s*([\w+#.-]*)/.exec(line);
    if (fence) {
      flush();
      const marker = fence[2];
      const body: string[] = [];
      while (++i < lines.length && !lines[i].trimStart().startsWith(marker)) body.push(lines[i]);
      const lang = fence[3] ? `<span class="code-lang">${escape(fence[3])}</span>` : "";
      html.push(`<pre class="code"${fence[3] ? ` data-language="${escape(fence[3])}"` : ""}>${lang}<code>${escape(body.join("\n"))}</code></pre>`);
      continue;
    }
    if (!line.trim()) {
      flush();
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      flush();
      const level = Math.min(heading[1].length + 2, 6);
      html.push(`<h${level}>${inline(heading[2], allowAppLinks)}</h${level}>`);
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      flush();
      html.push("<hr>");
      continue;
    }
    if (/^\s*>/.test(line)) {
      flush();
      const quote: string[] = [];
      for (; i < lines.length && /^\s*>/.test(lines[i]); i++) quote.push(lines[i].replace(/^\s*>\s?/, ""));
      i--;
      html.push(`<blockquote>${renderMarkdown(quote.join("\n"), options)}</blockquote>`);
      continue;
    }
    if (line.includes("|") && i + 1 < lines.length && isTableDivider(lines[i + 1])) {
      flush();
      const head = cells(line, allowAppLinks);
      const rows: string[][] = [];
      for (i += 2; i < lines.length && lines[i].includes("|") && lines[i].trim(); i++) rows.push(cells(lines[i], allowAppLinks));
      i--;
      html.push(
        `<div class="table"><table><thead><tr>${head.map((c) => `<th>${c}</th>`).join("")}</tr></thead><tbody>${rows
          .map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`)
          .join("")}</tbody></table></div>`,
      );
      continue;
    }
    const item = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line);
    if (item) {
      flush();
      const ordered = /\d/.test(item[2]);
      const items: string[] = [];
      for (; i < lines.length; i++) {
        const m = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(lines[i]);
        if (m && /\d/.test(m[2]) === ordered) {
          const task = /^\[([ xX])\]\s+(.*)$/.exec(m[3]);
          const nested = m[1].length >= 2 ? ' class="nested"' : "";
          items.push(
            task
              ? `<li class="task${m[1].length >= 2 ? " nested" : ""}"><span class="check${task[1] === " " ? "" : " done"}"></span>${inline(task[2], allowAppLinks)}</li>`
              : `<li${nested}>${inline(m[3], allowAppLinks)}</li>`,
          );
        } else if (lines[i].trim() && /^\s{2,}/.test(lines[i]) && items.length) {
          const continuation = inline(lines[i].trim(), allowAppLinks);
          items[items.length - 1] = items[items.length - 1].replace(/<\/li>$/, () => ` ${continuation}</li>`);
        } else break;
      }
      i--;
      html.push(ordered ? `<ol>${items.join("")}</ol>` : `<ul>${items.join("")}</ul>`);
      continue;
    }
    paragraph.push(line);
  }
  flush();
  return html.join("");
}
