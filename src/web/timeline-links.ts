const IMAGE = /!\[([^\]\n]*)\]\(\s*<?([^)\s>]+)>?(\s+"[^"]*")?\s*\)/g;
const IMAGE_EXT = /\.(png|jpe?g|webp|gif|bmp|avif)$/i;

export function rewriteImageSources(markdown: string, base: string): string {
  if (!markdown.includes("![")) return markdown;
  return markdown.replace(IMAGE, (match, alt: string, src: string, title = "") => {
    if (/^(https?:|data:|blob:)/i.test(src)) return match;
    let path = src;
    if (/^file:\/\//i.test(path)) {
      try {
        path = decodeURIComponent(new URL(path).pathname);
      } catch {
        return match;
      }
    }
    if (!IMAGE_EXT.test(path)) return match;
    return `![${alt}](${base}/image?path=${encodeURIComponent(path)}${title})`;
  });
}

export interface FileViewState {
  rendered: boolean;
  scrollTop: number;
  mark: { top: number; height: number } | null;
  jumped: number;
}

export interface LineRange { line: number; end?: number }

export type FileLink =
  | ({ kind: "open"; session: string; path: string } & Partial<LineRange>)
  | { kind: "reveal"; session: string; path: string }
  | { kind: "copy"; path: string };

export interface FileLinkContext {
  session: string;
  cwd: string;
  workspace: string;
  localHost?: boolean;
}

const COPY_PREFIX = "#litepaseo-copy-path=";
const COPY_TITLE = "Can't be opened here: click to copy the path";
const LINK = /(?<![!\\])\[((?:[^[\]\n]|\[[^[\]\n]*\](?:\([^()\s]*(?:\s+"[^"\n]*")?\))?)*)\]\(\s*(<[^>\n]+>|[^)\s]+)(\s+"[^"\n]*")?\s*\)/g;
const mdHref = (href: string) => href.replace(/[()<>\s]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0"));
const mdTitle = (title: string) => `"${title.replace(/"/g, "'")}"`;

const DRIVE = /^[A-Za-z]:[\\/]/;
const isAbsolutePath = (path: string) => path.startsWith("/") || DRIVE.test(path);

function normalize(path: string) {
  let p = /^\/[A-Za-z]:[\\/]/.test(path) ? path.slice(1) : path;
  let prefix = "/";
  if (DRIVE.test(p)) {
    prefix = p[0].toUpperCase() + ":/";
    p = p.slice(3).replace(/\\/g, "/");
  }
  const out: string[] = [];
  for (const part of p.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") out.pop();
    else out.push(part);
  }
  return prefix + out.join("/");
}

/** Literal tool file arguments (unlike Markdown links, ? and # can be part of the filename). */
export function normalizeToolPath(path: string, cwd: string): string | null {
  if (/^file:\/\//i.test(path)) {
    try { path = decodeURIComponent(new URL(path).pathname); } catch { return null; }
  } else if (!DRIVE.test(path) && /^[a-z][a-z\d+.-]*:/i.test(path)) return null;
  if (/^~[\\/]/.test(path)) {
    const home = homeOf(cwd);
    if (!home) return path;
    path = home + "/" + path.slice(2);
  }
  if (/^\/[a-z]:[\\/]/i.test(path) || isAbsolutePath(path)) return normalize(path);
  if (cwd) return normalize(cwd + "/" + path);
  const parts: string[] = [];
  for (const part of path.split("/")) {
    if (part === ".." && parts.length && parts.at(-1) !== "..") parts.pop();
    else if (part && part !== ".") parts.push(part);
  }
  return parts.join("/") || null;
}

function homeOf(workspace: string) {
  return workspace ? /^(\/home\/[^/]+|\/Users\/[^/]+|\/root|[A-Z]:\/Users\/[^/]+)(?=\/|$)/.exec(normalize(workspace))?.[1] ?? null : null;
}

function within(path: string, dir: string) {
  if (!dir) return null;
  const base = normalize(dir);
  const p = path.replace(/\/$/, "") || "/";
  if (p === base) return "";
  const root = base.endsWith("/") ? base : base + "/";
  return p.startsWith(root) ? p.slice(root.length) : null;
}

export function localLinkPath(href: string, cwd: string): string | null {
  return localLinkTarget(href, cwd)?.path ?? null;
}

const lineRange = (line: string | undefined, end: string | undefined): LineRange | undefined => {
  const start = Number(line);
  if (!Number.isInteger(start) || start < 1) return undefined;
  const last = Number(end);
  return Number.isInteger(last) && last > start ? { line: start, end: last } : { line: start };
};

export function parseLineRange(text: string | null | undefined): LineRange | undefined {
  const m = /^(\d+)(?:-(\d+))?$/.exec(text ?? "");
  return m ? lineRange(m[1], m[2]) : undefined;
}
const formatLineRange = (range: LineRange) => (range.end ? `${range.line}-${range.end}` : String(range.line));

// Restrict implicit references to standalone source filenames with unambiguous extensions.
const SOURCE_NAME = /^[a-z_][\w-]*\.(?:vue|tsx?|jsx?|svelte)(?::\d+(?:-\d+)?)?$/i;

export function localLinkTarget(href: string, cwd: string, home?: string | null): ({ path: string } & Partial<LineRange>) | null {
  let target = href.trim().replace(/^<(.*)>$/, "$1").trim();
  if (!target || /^[#?]/.test(target) || target.startsWith("//") || target.startsWith("/?") || target.startsWith("/api/")) return null;
  if (/^file:/i.test(target)) {
    try {
      target = new URL(target).pathname;
    } catch {
      return null;
    }
  } else if (!DRIVE.test(target) && /^[a-z][a-z\d+.-]*:/i.test(target) && !/^[^/:\\?#]+\.[a-z\d]+:\d+(?::\d+|-\d+)?$/i.test(target)) return null;
  const hash = /#L(\d+)(?:C\d+)?(?:-L?(\d+)(?:C\d+)?)?$/i.exec(target);
  let range = hash ? lineRange(hash[1], hash[2]) : undefined;
  target = target.replace(/[?#].*$/, "");
  try {
    target = decodeURIComponent(target);
  } catch {
    /* keep raw */
  }
  const colon = /:(\d+)(?::\d+|-(\d+))?$/.exec(target);
  if (colon) {
    range ??= lineRange(colon[1], colon[2]);
    target = target.slice(0, colon.index);
  }
  if (!target) return null;
  const directory = /[\\/]$/.test(target);
  if (/^~(?=[\\/]|$)/.test(target)) {
    if (!home) return { path: target, ...(directory ? {} : range) };
    target = home + "/" + target.slice(1);
  }
  const path = isAbsolutePath(target) ? normalize(target) : cwd ? normalize(`${cwd}/${target}`) : null;
  if (!path) return null;
  return directory ? { path: path.endsWith("/") ? path : path + "/" } : { path, ...range };
}

function mapProse(markdown: string, fn: (text: string) => string, inline?: (span: string, before: string, after: string) => string) {
  let out = "";
  let fence: string | null = null;
  let prose = "";
  const flush = () => {
    let depth = 0;
    out += prose.split(/((`+)[\s\S]*?[^`]\2(?!`))/).map((part, i, parts) => {
      if (i % 3 === 0) {
        if (inline) for (const bracket of part.match(/[[\]]/g) ?? [])
          depth = bracket === "[" ? depth + 1 : Math.max(0, depth - 1);
        return fn(part);
      }
      if (depth && i % 3 === 1) return part;
      if (i % 3 === 2) return "";
      return inline?.(part, parts[i - 1]!, parts[i + 2]!) ?? part;
    }).join("");
    prose = "";
  };
  for (const line of markdown.split(/(?<=\n)/)) {
    const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      out += line;
      if (marker && marker[0] === fence[0] && marker.length >= fence.length && !line.trim().slice(marker.length).trim()) fence = null;
    } else if (marker) {
      flush();
      fence = marker;
      out += line;
    } else prose += line;
  }
  flush();
  return out;
}

const deepLink = (context: FileLinkContext, params: string) => mdHref(`/?session=${encodeURIComponent(context.session)}&${params}`);

function fileLinkDestination(found: { path: string } & Partial<LineRange>, context?: FileLinkContext) {
  const relative = context?.session && isAbsolutePath(found.path) ? within(found.path, context.workspace) : null;
  if (context && relative !== null && found.path.endsWith("/"))
    return { href: deepLink(context, `dir=${encodeURIComponent(relative || ".")}`), title: (relative || ".") + "/" };
  if (context && relative) {
    const lines = found.line ? formatLineRange({ line: found.line, end: found.end }) : "";
    return { href: deepLink(context, `file=${encodeURIComponent(relative)}${lines ? `&line=${lines}` : ""}`), title: relative + (lines ? `:${lines}` : "") };
  }
  return { href: COPY_PREFIX + mdHref(encodeURIComponent(found.path)), title: COPY_TITLE };
}

function localLink(shown: string, found: { path: string } & Partial<LineRange>, context: FileLinkContext) {
  const { href, title } = fileLinkDestination(found, context);
  return `[${shown}](${href} ${mdTitle(title)})`;
}

export function fileReferenceHref(path: string, range?: LineRange, context?: FileLinkContext): string {
  const full = normalizeToolPath(path, context?.cwd || context?.workspace || "") ?? path;
  return fileLinkDestination({ path: /[\\/]$/.test(path) && !full.endsWith("/") ? full + "/" : full, ...range }, context).href;
}

const resolveIn = (context: FileLinkContext) => ({ cwd: context.cwd || context.workspace, home: homeOf(context.workspace || context.cwd) });

export function rewriteFileLinks(markdown: string, context: FileLinkContext): string {
  if ((!markdown.includes("](") && !markdown.includes("`")) || !context.session) return markdown;
  const { cwd, home } = resolveIn(context);
  return mapProse(markdown, (text) =>
    text.replace(LINK, (match, label: string, href: string) => {
      const found = localLinkTarget(href, cwd, home);
      return found ? localLink(label.trim() || found.path, found, context) : match;
    }),
    (span, before, after) => {
      const name = span.slice(1, -1);
      if (!SOURCE_NAME.test(name) || /\.js$/i.test(name) || /(?:branch|checkout|switch)\s*$/i.test(before) ||
        /[^\s(]$/.test(before) || /^[^\s.,;:!?)]/.test(after)) return span;
      const found = localLinkTarget(name, context.workspace || cwd, home);
      return found ? localLink(span, found, context) : span;
    },
  );
}

const MD_LINK_OR_URL = /!?\[[^\]]*\]\([^)]*\)|https?:\/\/[^\s<>)]+/g;
const CROSS_REPO_REF = /(^|[\s([,;:])([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)#(\d+)\b/g;
const LOCAL_ISSUE_REF = /(^|[\s([,;:])#(\d+)\b/g;

function issueUrlFor(repoBase: string, number: string): string {
  const clean = repoBase.replace(/\/+$/, "");
  try {
    if (/gitlab/i.test(new URL(clean).hostname)) return `${clean}/-/issues/${number}`;
  } catch {
    /* ignore malformed URL */
  }
  return `${clean}/issues/${number}`;
}

export function rewriteIssueLinks(markdown: string, repoUrl?: string | null): string {
  if (!markdown.includes("#")) return markdown;
  const normalizedRepo = repoUrl && /^https?:\/\//i.test(repoUrl) ? repoUrl.replace(/\/+$/, "") : null;
  let forgeOrigin = "https://github.com";
  if (normalizedRepo) {
    try {
      forgeOrigin = new URL(normalizedRepo).origin;
    } catch {
      /* keep GitHub default */
    }
  }
  return mapProse(markdown, (text) => {
    const out: string[] = [];
    let last = 0;
    for (const m of text.matchAll(MD_LINK_OR_URL)) {
      const idx = m.index ?? 0;
      if (idx > last) out.push(rewriteIssueChunk(text.slice(last, idx), forgeOrigin, normalizedRepo));
      out.push(m[0]);
      last = idx + m[0].length;
    }
    if (last < text.length) out.push(rewriteIssueChunk(text.slice(last), forgeOrigin, normalizedRepo));
    return out.join("");
  });
}

function rewriteIssueChunk(chunk: string, forgeOrigin: string, repoUrl: string | null): string {
  let out = chunk.replace(CROSS_REPO_REF, (_m, lead: string, slug: string, num: string) =>
    `${lead}[${slug}#${num}](${issueUrlFor(`${forgeOrigin}/${slug}`, num)})`,
  );
  if (repoUrl) {
    out = out.replace(LOCAL_ISSUE_REF, (_m, lead: string, num: string) =>
      `${lead}[#${num}](${issueUrlFor(repoUrl, num)})`,
    );
  }
  return out;
}

const MATERIALIZED = /\/paseo-attachments-[A-Za-z0-9_-]{1,32}\/[a-f0-9]{64}\.[a-z0-9]+$/i;

/** Run before rewriteFileLinks: serves host raster images, opens other workspace files, or falls back to copy-path. */
function rewriteLocalImages(markdown: string, context: FileLinkContext, raster: (path: string, relative: string | null) => string | null) {
  if (!markdown.includes("![") || !context.session) return markdown;
  const { cwd, home } = resolveIn(context);
  return mapProse(markdown, (text) =>
    text.replace(IMAGE, (match, alt: string, src: string, title = "") => {
      const found = localLinkTarget(src, cwd, home);
      if (!found) return match;
      const { path } = found;
      const relative = isAbsolutePath(path) && !path.endsWith("/") ? within(path, context.workspace) || null : null;
      const url = IMAGE_EXT.test(path) ? raster(path, relative) : null;
      if (url) return `![${alt}](${mdHref(url)}${title})`;
      return localLink(alt.trim() || path.replace(/\/$/, "").split("/").pop() || path, { path }, context);
    }),
  );
}

export function rewriteMessageImages(markdown: string, base: string, context: FileLinkContext): string {
  const fs = base.replace(/\/agents\/[^/]+$/, "/fs");
  const workspace = context.workspace;
  return rewriteLocalImages(markdown, context, (path, relative) => {
    if (relative !== null && !within(path, context.cwd) && !MATERIALIZED.test(path))
      return `${fs}/raw?cwd=${encodeURIComponent(workspace)}&path=${encodeURIComponent(relative)}`;
    return isAbsolutePath(path) ? `${base}/image?path=${encodeURIComponent(path)}` : null;
  });
}

export function rewriteFileImages(markdown: string, context: FileLinkContext & { rawBase: string }): string {
  const workspace = context.workspace;
  return rewriteLocalImages(markdown, context, (_path, relative) =>
    relative !== null ? `${context.rawBase}/raw?cwd=${encodeURIComponent(workspace)}&path=${encodeURIComponent(relative)}` : null);
}

export function parseFileLink(href: string | null | undefined): FileLink | null {
  if (!href) return null;
  if (href.startsWith(COPY_PREFIX)) {
    try {
      return { kind: "copy", path: decodeURIComponent(href.slice(COPY_PREFIX.length)) };
    } catch {
      return null;
    }
  }
  if (!href.startsWith("/?")) return null;
  const params = new URLSearchParams(href.slice(2));
  const session = params.get("session");
  const file = params.get("file");
  const dir = params.get("dir");
  if (!session) return null;
  if (file) return { kind: "open", session, path: file, ...parseLineRange(params.get("line")) };
  return dir ? { kind: "reveal", session, path: dir } : null;
}
