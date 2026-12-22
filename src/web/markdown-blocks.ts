import { Marked, type Token, type Tokens, type TokensList } from "marked";

const ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (ch) => ESCAPES[ch]!);
}

const APP_LINK = /^(\/\?session=|#litepaseo-copy-path=)/;
const EXTERNAL_LINK = /^(?:https?:\/\/|mailto:)/i;
const SAFE_IMAGE = /^(?:\/api\/hosts\/|https?:\/\/)/i;

function classifyHref(raw: string | null | undefined): { kind: "app" | "external" | "anchor"; href: string } | null {
  const href = (raw ?? "").trim();
  if (!href) return null;
  if (APP_LINK.test(href)) return { kind: "app", href };
  if (EXTERNAL_LINK.test(href)) return { kind: "external", href };
  if (href.startsWith("#")) return { kind: "anchor", href };
  return null;
}

function safeImageSrc(raw: string | null | undefined): string | null {
  const src = (raw ?? "").trim();
  return src && SAFE_IMAGE.test(src) ? src : null;
}

const FENCE_OPEN = /^[ \t]{0,3}(`{3,}|~{3,})/;
const FENCE_CLOSE = /^[ \t]{0,3}(`{3,}|~{3,})[ \t]*$/;

/**
 * Returns true when a fenced code token has an opening fence without a matching closing fence.
 * Indented code blocks return false.
 */
export function isUnclosedFence(raw: string): boolean {
  const open = FENCE_OPEN.exec(raw);
  if (!open) return false;
  const fence = open[1]!;
  const rest = raw.slice(open[0].length);
  const nl = rest.indexOf("\n");
  if (nl < 0) return true;
  const body = rest.slice(nl + 1).replace(/\n+$/, "");
  const lastLine = body.slice(body.lastIndexOf("\n") + 1);
  const close = FENCE_CLOSE.exec(lastLine);
  return !(close && close[1]![0] === fence[0] && close[1]!.length >= fence.length);
}

const UNSAFE_TEXT = /([<>"'])|&(?!(?:#\d{1,7}|#[Xx][a-fA-F0-9]{1,6}|\w+);)/g;

function createMarked(): Marked {
  return new Marked({
    gfm: true,
    breaks: false,
    tokenizer: {
      tag(src: string) {
        if (src.charCodeAt(0) !== 60) return;
        const cap = this.rules.inline.tag.exec(src);
        if (!cap) return;
        // Raw HTML is always escaped, so literal <a>/<code>/<script> tags must never mutate
        // marked's inLink or inRawBlock state (which suppresses link parsing and HTML escaping).
        return {
          type: "html",
          raw: cap[0],
          inLink: this.lexer.state.inLink,
          inRawBlock: false,
          block: false,
          text: cap[0],
        };
      },
    },
    renderer: {
      text(token: Tokens.Text | Tokens.Escape) {
        if ("tokens" in token && token.tokens) return this.parser.parseInline(token.tokens);
        // Ignore marked's `escaped` flag so raw text can never bypass HTML escaping into v-html.
        return token.text.replace(UNSAFE_TEXT, (m) => ESCAPES[m] ?? "&amp;");
      },
      html({ text, block }: Tokens.HTML | Tokens.Tag) {
        if (!text) return "";
        if (block) {
          const trimmed = text.replace(/\n+$/, "");
          return trimmed ? `<p>${escapeHtml(trimmed)}</p>\n` : "";
        }
        return escapeHtml(text);
      },
      link({ href, title, text, tokens, autolink }: Tokens.Link) {
        const body = autolink ? escapeHtml(text) : this.parser.parseInline(tokens);
        const safe = classifyHref(href);
        if (!safe) return body;
        const titleAttr = title ? ` title="${escapeHtml(title)}"` : "";
        const target = safe.kind === "external" ? ' target="_blank" rel="noopener noreferrer"' : "";
        return `<a href="${escapeHtml(safe.href)}"${titleAttr}${target}>${body}</a>`;
      },
      image({ href, title, text, tokens }: Tokens.Image) {
        const alt = tokens ? this.parser.parseInline(tokens, this.parser.textRenderer) : text;
        const src = safeImageSrc(href);
        if (!src) return escapeHtml(alt);
        const titleAttr = title ? ` title="${escapeHtml(title)}"` : "";
        return `<img src="${escapeHtml(src)}" alt="${escapeHtml(alt)}"${titleAttr} loading="lazy" decoding="async">`;
      },
      table(token: Tokens.Table) {
        let headerCells = "";
        for (const cell of token.header) headerCells += this.tablecell(cell);
        const thead = `<thead>\n${this.tablerow({ text: headerCells })}</thead>\n`;
        let bodyRows = "";
        for (const row of token.rows) {
          let rowCells = "";
          for (const cell of row) rowCells += this.tablecell(cell);
          bodyRows += this.tablerow({ text: rowCells });
        }
        const tbody = bodyRows ? `<tbody>\n${bodyRows}</tbody>\n` : "";
        return `<div class="table-wrap"><table>\n${thead}${tbody}</table></div>\n`;
      },
      listitem(item: Tokens.ListItem) {
        const content = this.parser.parse(item.tokens);
        if (item.task) return `<li class="task">${content}</li>\n`;
        return `<li>${content}</li>\n`;
      },
      checkbox({ checked }: Tokens.Checkbox) {
        return `<input type="checkbox" disabled${checked ? " checked" : ""}> `;
      },
      code({ text, lang }: Tokens.Code) {
        const tag = (lang ?? "").trim().split(/\s+/)[0] ?? "";
        const trimmed = text.replace(/\n$/, "");
        const attr = tag ? ` data-language="${escapeHtml(tag)}"` : "";
        return `<pre class="code"${attr}><code>${escapeHtml(trimmed)}</code></pre>\n`;
      },
    },
  });
}

const markedInstance = createMarked();

export interface CodeBlockPayload {
  language: string;
  code: string;
  raw: string;
  loading: boolean;
}

export type MarkdownBlock =
  | { kind: "code"; raw: string; node: CodeBlockPayload }
  | { kind: "html"; raw: string; linksKey: string; html: string };

function linksFingerprint(links: TokensList["links"]): string {
  const keys = Object.keys(links);
  if (!keys.length) return "";
  keys.sort();
  return keys.map((k) => `${k}=${links[k]?.href ?? ""}\0${links[k]?.title ?? ""}`).join("\n");
}

function renderSingleToken(token: Token, links: TokensList["links"]): string {
  const single = Object.assign([token], { links }) as TokensList;
  return markedInstance.parser(single);
}

/**
 * Lexes Markdown into top-level blocks and reuses unchanged HTML blocks from `previous` so
 * settled paragraphs, lists, blockquotes and tables keep their exact DOM nodes while streaming.
 */
export function parseMarkdownBlocks(
  source: string,
  final: boolean,
  previous?: readonly MarkdownBlock[],
): MarkdownBlock[] {
  if (!source) return [];
  const tokens = markedInstance.lexer(source);
  const linksKey = linksFingerprint(tokens.links);
  const visible = tokens.filter((t) => t.type !== "space" && t.type !== "def");
  const blocks: MarkdownBlock[] = [];

  for (let i = 0; i < visible.length; i++) {
    const token = visible[i]!;
    if (token.type === "code") {
      const codeToken = token as Tokens.Code;
      const loading = !final && i === visible.length - 1 && isUnclosedFence(codeToken.raw);
      const prev = previous?.[blocks.length];
      if (
        prev?.kind === "code" &&
        prev.raw === codeToken.raw &&
        prev.node.loading === loading
      ) {
        blocks.push(prev);
      } else {
        blocks.push({
          kind: "code",
          raw: codeToken.raw,
          node: {
            language: codeToken.lang ?? "",
            code: codeToken.text,
            raw: codeToken.text,
            loading,
          },
        });
      }
      continue;
    }

    const prev = previous?.[blocks.length];
    if (prev?.kind === "html" && prev.raw === token.raw && prev.linksKey === linksKey) {
      blocks.push(prev);
      continue;
    }
    const html = renderSingleToken(token, tokens.links);
    if (!html) continue;
    blocks.push({ kind: "html", raw: token.raw, linksKey, html });
  }

  return blocks;
}
