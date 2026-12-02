import { get as httpGet, type IncomingMessage } from "node:http";
import { get as httpsGet } from "node:https";
import { isIP } from "node:net";
import { decodeHTML } from "entities/decode";
import { assertPublic, parseHttpUrl, resolveAll, type Lookup } from "./project-icon-import.ts";
import type { App } from "./route-context.ts";

export const MAX_PREVIEW_BYTES = 64 * 1024;
const MAX_URL_LENGTH = 4096;
const MAX_REDIRECTS = 5;
const MAX_IN_FLIGHT = 32;

export interface LinkPreview {
  url: string;
  finalUrl: string;
  host: string;
  title: string | null;
}

interface Page {
  status: number;
  headers: Pick<Headers, "get">;
  body: AsyncIterable<Uint8Array | string>;
  close(): void;
}
type OpenPage = (url: URL, address: string, signal: AbortSignal) => Promise<Page>;

// Connect to the validated IP, not the hostname (which could resolve differently on a second
// lookup). Preserve the HTTP Host and HTTPS SNI/hostname verification. No cookies, proxies,
// pooled connections or automatic redirects are involved.
const openPinnedPage: OpenPage = (url, address, signal) => new Promise((resolve, reject) => {
  const https = url.protocol === "https:";
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const receive = (message: IncomingMessage) => resolve({
    status: message.statusCode ?? 0,
    headers: { get: (name) => message.headers[name]?.toString() ?? null },
    body: message,
    close: () => message.destroy(),
  });
  const request = (https ? httpsGet : httpGet)({
    hostname: address, port: url.port || undefined, path: url.pathname + url.search, agent: false, signal,
    ...(https && !isIP(host) ? { servername: host.replace(/\.$/, "") } : {}),
    headers: { host: url.host, accept: "text/html, application/xhtml+xml", "accept-encoding": "identity" },
  }, receive);
  request.on("error", reject);
});

export function extractPageTitle(html: string): string | null {
  // Skip comments and text-only elements that can contain a literal <title>. Titles are
  // RCDATA: decode entities, but don't treat the resulting text as markup.
  const tokens = /<!--[\s\S]*?(?:-->|$)|<([a-z][\w:-]*)(?=[\s/>])(?:[^'"<>]|"[^"]*"|'[^']*')*>/gi;
  for (let match = tokens.exec(html); match; match = tokens.exec(html)) {
    const element = match[1]?.toLowerCase();
    if (!element || !/^(?:title|script|style|textarea|template|iframe|xmp|noembed|noframes|noscript)$/.test(element)) continue;
    const close = new RegExp(`</${element}\\s*>`, "gi");
    close.lastIndex = tokens.lastIndex;
    const end = close.exec(html);
    if (!end) return null;
    if (element !== "title") {
      tokens.lastIndex = close.lastIndex;
      continue;
    }
    const clean = decodeHTML(html.slice(tokens.lastIndex, end.index)).replace(/\s+/gu, " ").trim();
    return Array.from(clean).slice(0, 200).join("") || null;
  }
  return null;
}

async function pageTitle(page: Page): Promise<string | null> {
  const type = page.headers.get("content-type") ?? "";
  const encoding = page.headers.get("content-encoding");
  if (!/^(text\/html|application\/xhtml\+xml)$/i.test(type.split(";", 1)[0].trim()) || (encoding && encoding !== "identity"))
    throw new Error("Not an HTML page");
  let decoder: TextDecoder;
  try { decoder = new TextDecoder(/;\s*charset\s*=\s*["']?([^\s;"']+)/i.exec(type)?.[1]); }
  catch { decoder = new TextDecoder(); }
  let remaining = MAX_PREVIEW_BYTES;
  let html = "";
  for await (const chunk of page.body) {
    const bytes = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
    const part = bytes.subarray(0, remaining);
    html += decoder.decode(part, { stream: true });
    remaining -= part.byteLength;
    if (remaining === 0) break;
  }
  return extractPageTitle(html + decoder.decode());
}

interface PreviewOptions {
  lookup?: Lookup;
  openPage?: OpenPage;
  timeoutMs?: number;
  ttlMs?: number;
  maxEntries?: number;
  now?: () => number;
}

export function createLinkPreview({ lookup = resolveAll, openPage = openPinnedPage, timeoutMs = 4_000,
  ttlMs = 15 * 60_000, maxEntries = 200, now = Date.now }: PreviewOptions = {}) {
  const cache = new Map<string, { expires: number; result: LinkPreview | null }>();
  const pending = new Map<string, Promise<LinkPreview | null>>();
  let activeLoads = 0;

  async function load(start: URL, signal: AbortSignal): Promise<LinkPreview> {
    let url = start;
    for (let hop = 0; ; hop++) {
      const addresses = await assertPublic(url, lookup);
      signal.throwIfAborted();
      const address = addresses.find((ip) => isIP(ip) === 4) ?? addresses[0]!;
      const page = await openPage(url, address, signal);
      try {
        const location = page.headers.get("location");
        if ([301, 302, 303, 307, 308].includes(page.status) && location) {
          if (hop >= MAX_REDIRECTS || location.length > MAX_URL_LENGTH) throw new Error("Invalid redirect");
          url = parseHttpUrl(location, url);
          url.hash = "";
          continue;
        }
        if (page.status < 200 || page.status >= 300) throw new Error("Page unavailable");
        return { url: start.href, finalUrl: url.href, host: url.hostname, title: await pageTitle(page) };
      } finally {
        page.close();
      }
    }
  }

  async function fetchPreview(url: URL) {
    const controller = new AbortController();
    // Race the whole operation, including DNS and all redirects. DNS itself can't be aborted;
    // keep the concurrency slot occupied until the underlying load actually settles so a
    // stalled resolver cannot accumulate unbounded background lookups.
    activeLoads++;
    const work = load(url, controller.signal).finally(() => { activeLoads--; });
    work.catch(() => {});
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        work,
        new Promise<null>((resolve) => { timer = setTimeout(() => { controller.abort(); resolve(null); }, timeoutMs); }),
      ]);
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  return async (value: string): Promise<LinkPreview | null> => {
    const raw = value.trim();
    if (raw.length > MAX_URL_LENGTH || !/^https?:\/\//i.test(raw)) throw new Error("Expected an HTTP or HTTPS URL");
    const url = parseHttpUrl(raw);
    url.hash = "";
    const key = url.href;
    const hit = cache.get(key);
    if (hit) {
      cache.delete(key);
      if (hit.expires > now()) {
        cache.set(key, hit);
        return hit.result;
      }
    }
    const active = pending.get(key);
    if (active) return active;
    if (activeLoads >= MAX_IN_FLIGHT) return null;
    const request = fetchPreview(url).then((result) => {
      pending.delete(key);
      cache.set(key, { expires: now() + ttlMs, result });
      if (cache.size > maxEntries) cache.delete(cache.keys().next().value!);
      return result;
    });
    pending.set(key, request);
    return request;
  };
}

export function registerLinkPreview(app: App, preview = createLinkPreview()) {
  app.get("/api/link-preview", async (c) => {
    c.header("Cache-Control", "no-store");
    try {
      const result = await preview(c.req.query("url") ?? "");
      return result ? c.json(result) : c.json({ error: "Link preview unavailable" }, 422);
    } catch {
      return c.json({ error: "Expected a valid HTTP or HTTPS URL without credentials" }, 400);
    }
  });
}
