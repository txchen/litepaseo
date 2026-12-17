import { posix, win32 } from "node:path";
import { z } from "zod";
import type { WorkspaceScriptInfo } from "../shared/wire.ts";
import { imageMime, MAX_IMAGE_BYTES } from "./media.ts";
import { errorMessage, hostPath as path, type App, type RouteContext } from "./route-context.ts";

/** Upstream tunnel diagnostics can contain credentials and private endpoint URLs. */
function sanitizeScript(script: WorkspaceScriptInfo): WorkspaceScriptInfo {
  if (!script.tunnel) return script;
  const { exposureId, providerId, state, stability, error } = script.tunnel;
  let url: string | null = null;
  try {
    const value = script.tunnel.url;
    if (value && /^https?:\/\//i.test(value)) {
      const parsed = new URL(value);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") url = value;
    }
  } catch { /* Invalid public URLs are not links. */ }
  return { ...script, tunnel: { exposureId, providerId, state, stability, url, detail: null,
    error: error ? "Tunnel unavailable. Check tunnel configuration on the host." : null } };
}

function sanitizeScriptResponse<T extends { error: string | null; script?: WorkspaceScriptInfo | null; scripts?: WorkspaceScriptInfo[] }>(result: T): T {
  return { ...result,
    ...(result.script ? { script: sanitizeScript(result.script) } : {}),
    ...(result.scripts ? { scripts: result.scripts.map(sanitizeScript) } : {}),
  };
}

/** Text files larger than this open truncated: the viewer is for reading, not for dumps. */
const MAX_TEXT_BYTES = 1024 * 1024;
const MAX_DOWNLOAD_BYTES = 32 * 1024 * 1024;
const MAX_ENTRIES = 2000;
const SEARCH_CACHE_MS = 15_000;
const DIFF_CACHE_MS = 30_000;
const DIFF_CACHE_MAX = 16;
const SEARCH_MAX_FILES = 1500;
const SEARCH_MAX_DIRS = 120;
const SEARCH_BUDGET_MS = 1500;
const SEARCH_SKIP = new Set([".git", "node_modules", "dist", "build", ".next", ".nuxt", "target", "__pycache__", ".venv", "venv", ".cache", "coverage"]);
const clampSize = (value: string | undefined, fallback: number, min: number, max: number) => {
  const n = Math.trunc(Number(value));
  return Number.isFinite(n) && n > 0 ? Math.min(max, Math.max(min, n)) : fallback;
};

function stripFileDiffTokens(file: any) {
  if (!file || !Array.isArray(file.hunks)) return file;
  return {
    ...file,
    hunks: file.hunks.map((hunk: any) => ({
      ...hunk,
      lines: Array.isArray(hunk.lines)
        ? hunk.lines.map((line: any) => {
            if (!line || !("tokens" in line)) return line;
            const { tokens: _tokens, ...rest } = line;
            return rest;
          })
        : hunk.lines,
    })),
  };
}

function summarizeDiffFile(file: any) {
  if (!file || typeof file !== "object") return file;
  const { hunks: _hunks, ...summary } = file;
  return summary;
}

export function registerWorkspaceRoutes(app: App, { hosts }: RouteContext) {
  const fileIndexCache = new Map<string, { at: number; files: string[] }>();
  const diffCache = new Map<string, { at: number; result: any }>();
  function invalidateDiffCache(hostId: string, cwd?: string) {
    const prefix = cwd ? `${hostId}\n${cwd}\n` : `${hostId}\n`;
    for (const key of diffCache.keys()) {
      if (key.startsWith(prefix)) diffCache.delete(key);
    }
  }
  async function checkoutDiff(hostId: string, cwd: string, mode: "uncommitted" | "base" | "all", baseRef?: string, allowCache = false) {
    const key = `${hostId}\n${cwd}\n${mode}\n${baseRef ?? ""}`;
    const now = Date.now();
    if (allowCache) {
      const cached = diffCache.get(key);
      if (cached && now - cached.at < DIFF_CACHE_MS) return cached.result;
    }
    const raw = await hosts.get(hostId).driver.getCheckoutDiff(cwd, { mode, ...(baseRef ? { baseRef } : {}) });
    if (raw.error) return raw;
    const result = Array.isArray(raw.files) ? { ...raw, files: raw.files.map(stripFileDiffTokens) } : raw;
    if (diffCache.has(key)) diffCache.delete(key);
    else if (diffCache.size >= DIFF_CACHE_MAX) {
      const oldest = diffCache.keys().next().value;
      if (oldest) diffCache.delete(oldest);
    }
    diffCache.set(key, { at: Date.now(), result });
    return result;
  }
  async function workspaceFiles(hostId: string, cwd: string): Promise<string[]> {
    const key = `${hostId}\n${cwd}`;
    const cached = fileIndexCache.get(key);
    const now = Date.now();
    if (cached && now - cached.at < SEARCH_CACHE_MS) return cached.files;
    const { driver } = hosts.get(hostId);
    const files: string[] = [];
    const queue: string[] = ["."];
    const deadline = now + SEARCH_BUDGET_MS;
    let dirs = 0;
    while (queue.length && files.length < SEARCH_MAX_FILES && dirs < SEARCH_MAX_DIRS && Date.now() < deadline) {
      const dir = queue.shift()!;
      dirs++;
      let result;
      try {
        result = await driver.listDirectory(cwd, dir);
      } catch (error) {
        if (dir === ".") throw error;
        continue;
      }
      for (const e of result.entries ?? []) {
        if (e.kind === "directory") {
          if (!SEARCH_SKIP.has(e.name)) queue.push(e.path);
        } else {
          files.push(e.path);
          if (files.length >= SEARCH_MAX_FILES) break;
        }
      }
    }
    if (fileIndexCache.size > 32) {
      const oldest = fileIndexCache.keys().next().value;
      if (oldest) fileIndexCache.delete(oldest);
    }
    fileIndexCache.set(key, { at: Date.now(), files });
    return files;
  }

  app.get("/api/hosts/:host/changes", async (c) => {
    const hostId = c.req.param("host");
    const cwd = path.parse(c.req.query("cwd"));
    const mode = z.enum(["uncommitted", "base", "all"]).catch("uncommitted").parse(c.req.query("mode"));
    const baseRef = z.string().trim().min(1).max(200).optional().parse(c.req.query("baseRef") || undefined);
    const summary = c.req.query("summary") === "1";
    const filePath = c.req.query("path") ? path.parse(c.req.query("path")) : undefined;
    const result = await checkoutDiff(hostId, cwd, mode, baseRef, Boolean(filePath));
    if (result.error) return c.json({ error: result.error.message }, 409);
    if (filePath) {
      const file = (result.files ?? []).find((f: any) => f.path === filePath);
      if (!file) return c.json({ error: "File diff not found" }, 404);
      return c.json({ file });
    }
    if (summary && Array.isArray(result.files)) {
      return c.json({ ...result, files: result.files.map(summarizeDiffFile) });
    }
    return c.json(result);
  });
  app.get("/api/hosts/:host/git/commits", async (c) => {
    const cwd = path.parse(c.req.query("cwd"));
    const { driver } = hosts.get(c.req.param("host"));
    if (typeof driver.listCheckoutCommits !== "function") return c.json({ baseRef: null, commits: [] });
    try {
      return c.json(await driver.listCheckoutCommits(cwd));
    } catch (error) {
      return c.json({ error: errorMessage(error, "Could not load commits") }, 502);
    }
  });
  app.get("/api/hosts/:host/git/commit-diff", async (c) => {
    const cwd = path.parse(c.req.query("cwd"));
    const sha = z.string().trim().min(4).max(80).regex(/^[0-9a-fA-F]+$/).parse(c.req.query("sha"));
    const filePath = path.parse(c.req.query("path"));
    const { driver } = hosts.get(c.req.param("host"));
    if (typeof driver.getCommitFileDiff !== "function") return c.json({ error: "Commit diff unsupported on this host" }, 409);
    try {
      const res = await driver.getCommitFileDiff(cwd, sha, filePath);
      return c.json(res?.file ? { ...res, file: stripFileDiffTokens(res.file) } : res);
    } catch (error) {
      return c.json({ error: errorMessage(error, "Could not load commit diff") }, 502);
    }
  });
  app.post("/api/hosts/:host/git/commit", async (c) => {
    const hostId = c.req.param("host");
    const input = z.object({ cwd: path, message: z.string().max(4000).optional(), addAll: z.boolean().optional() }).parse(await c.req.json());
    const { driver } = hosts.get(hostId);
    try {
      const res = await driver.checkoutCommit(input.cwd, { ...(input.message?.trim() ? { message: input.message.trim() } : {}), addAll: input.addAll !== false });
      if ((res as { error?: { message?: string } | null }).error) return c.json({ error: (res as { error: { message?: string } }).error.message || "Commit failed" }, 409);
      invalidateDiffCache(hostId, input.cwd);
      return c.json(res);
    } catch (error) {
      return c.json({ error: errorMessage(error, "Commit failed") }, 502);
    }
  });
  app.post("/api/hosts/:host/git/push", async (c) => {
    const hostId = c.req.param("host");
    const { cwd } = z.object({ cwd: path }).parse(await c.req.json());
    const { driver } = hosts.get(hostId);
    try {
      const res = await driver.checkoutPush(cwd);
      if ((res as { error?: { message?: string } | null }).error) return c.json({ error: (res as { error: { message?: string } }).error.message || "Push failed" }, 409);
      invalidateDiffCache(hostId, cwd);
      return c.json(res);
    } catch (error) {
      return c.json({ error: errorMessage(error, "Push failed") }, 502);
    }
  });
  app.get("/api/hosts/:host/git/pr-status", async (c) => {
    const cwd = path.parse(c.req.query("cwd"));
    const { driver } = hosts.get(c.req.param("host"));
    if (typeof driver.checkoutPrStatus !== "function") return c.json({ available: false });
    try {
      return c.json(await driver.checkoutPrStatus(cwd));
    } catch (error) {
      return c.json({ error: errorMessage(error, "PR status unavailable") }, 502);
    }
  });
  app.post("/api/hosts/:host/git/pr", async (c) => {
    const input = z.object({ cwd: path, title: z.string().max(300).optional(), body: z.string().max(20_000).optional(), baseRef: z.string().max(200).optional() }).parse(await c.req.json());
    const { driver } = hosts.get(c.req.param("host"));
    try {
      const res = await driver.checkoutPrCreate(input.cwd, {
        ...(input.title?.trim() ? { title: input.title.trim() } : {}),
        ...(input.body?.trim() ? { body: input.body.trim() } : {}),
        ...(input.baseRef?.trim() ? { baseRef: input.baseRef.trim() } : {}),
      });
      if ((res as { error?: { message?: string } | null }).error) return c.json({ error: (res as { error: { message?: string } }).error.message || "Could not create PR" }, 409);
      return c.json(res);
    } catch (error) {
      return c.json({ error: errorMessage(error, "Could not create PR") }, 502);
    }
  });
  app.post("/api/hosts/:host/workspaces/:workspace/base-branch", async (c) => {
    const hostId = c.req.param("host");
    const { baseRef } = z.object({ baseRef: z.string().trim().min(1).max(200) }).parse(await c.req.json());
    const { driver } = hosts.get(hostId);
    if (typeof driver.setWorkspaceBaseBranch !== "function") return c.json({ error: "Base branch setting unsupported" }, 409);
    try {
      const res = await driver.setWorkspaceBaseBranch({ workspaceId: c.req.param("workspace"), baseRef });
      invalidateDiffCache(hostId);
      return c.json(res);
    } catch (error) {
      return c.json({ error: errorMessage(error, "Could not set base branch") }, 502);
    }
  });
  app.get("/api/hosts/:host/workspaces/:workspace/scripts", async (c) => {
    const { driver } = hosts.get(c.req.param("host"));
    const info = driver.getLastServerInfoMessage?.();
    const canShareTunnels = info?.features?.workspaceScriptTunnels === true && typeof driver.openWorkspaceScriptTunnel === "function";
    if (typeof driver.listWorkspaceScripts !== "function") return c.json({ scripts: [], canShareTunnels });
    try {
      const res = await driver.listWorkspaceScripts(c.req.param("workspace"));
      if (res.error) return c.json({ error: res.error }, 502);
      return c.json({ scripts: (res.scripts ?? []).map(sanitizeScript), canShareTunnels });
    } catch (error) {
      return c.json({ error: errorMessage(error, "Could not list scripts") }, 502);
    }
  });
  app.get("/api/hosts/:host/tunnel-providers", async (c) => {
    const { driver } = hosts.get(c.req.param("host"));
    if (driver.getLastServerInfoMessage?.()?.features?.tunnelProviders !== true || typeof driver.listTunnelProviders !== "function")
      return c.json({ error: "Tunnel providers unsupported on this host" }, 409);
    try { return c.json({ providers: (await driver.listTunnelProviders()).providers }); }
    catch { return c.json({ error: "Could not load tunnel providers" }, 502); }
  });
  for (const action of ["open", "close"] as const) {
    app.post(`/api/hosts/:host/workspaces/:workspace/scripts/:name/tunnel/${action}`, async (c) => {
      const { driver } = hosts.get(c.req.param("host"));
      const method = action === "open" ? driver.openWorkspaceScriptTunnel : driver.closeWorkspaceScriptTunnel;
      if (driver.getLastServerInfoMessage?.()?.features?.workspaceScriptTunnels !== true || typeof method !== "function")
        return c.json({ error: "Script tunnels unsupported on this host" }, 409);
      const input = { workspaceId: c.req.param("workspace"), scriptName: c.req.param("name") };
      const provider = action === "open" ? z.object({ providerId: z.string().trim().min(1).max(200) }).parse(await c.req.json()) : null;
      try {
        const result = provider ? await driver.openWorkspaceScriptTunnel({ ...input, ...provider }) : await driver.closeWorkspaceScriptTunnel(input);
        if (result.error) return c.json({ error: `Could not ${action} script tunnel` }, 409);
        return c.json(sanitizeScriptResponse(result));
      } catch { return c.json({ error: `Could not ${action} script tunnel` }, 502); }
    });
  }
  app.post("/api/hosts/:host/workspaces/:workspace/scripts/:name/start", async (c) => {
    const { driver } = hosts.get(c.req.param("host"));
    const wsId = c.req.param("workspace"), name = c.req.param("name");
    try {
      const res = typeof driver.startWorkspaceScriptWithStatus === "function"
        ? await driver.startWorkspaceScriptWithStatus(wsId, name)
        : await driver.startWorkspaceScript(wsId, name);
      if (res.error) return c.json({ error: res.error }, 409);
      return c.json(sanitizeScriptResponse(res));
    } catch (error) {
      return c.json({ error: errorMessage(error, "Could not start script") }, 502);
    }
  });
  app.post("/api/hosts/:host/workspaces/:workspace/scripts/:name/stop", async (c) => {
    const { driver } = hosts.get(c.req.param("host"));
    if (typeof driver.stopWorkspaceScript !== "function") return c.json({ error: "Stopping scripts is unsupported on this host" }, 409);
    try {
      const res = await driver.stopWorkspaceScript(c.req.param("workspace"), c.req.param("name"));
      if (res.error) return c.json({ error: res.error }, 409);
      return c.json(sanitizeScriptResponse(res));
    } catch (error) {
      return c.json({ error: errorMessage(error, "Could not stop script") }, 502);
    }
  });
  app.get("/api/hosts/:host/fs/search", async (c) => {
    const hostId = c.req.param("host");
    const cwd = path.parse(c.req.query("cwd"));
    const q = (c.req.query("q") ?? "").trim().toLowerCase();
    const limit = clampSize(c.req.query("limit"), 40, 1, 100);
    try {
      const all = await workspaceFiles(hostId, cwd);
      if (!q) return c.json({ files: all.slice(0, limit), total: all.length });
      const tokens = q.split(/\s+/).filter(Boolean);
      const scored: { path: string; score: number }[] = [];
      for (const file of all) {
        const lower = file.toLowerCase();
        if (!tokens.every((t) => lower.includes(t))) continue;
        const base = lower.slice(lower.lastIndexOf("/") + 1);
        let score = 0;
        if (base === q) score = 100;
        else if (base.startsWith(q)) score = 80;
        else if (base.includes(q)) score = 60;
        else if (lower.startsWith(q)) score = 40;
        else score = 20;
        scored.push({ path: file, score: score - file.length * 0.01 });
      }
      scored.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
      return c.json({ files: scored.slice(0, limit).map((s) => s.path), total: scored.length });
    } catch (error) {
      return c.json({ error: errorMessage(error, "Could not search files") }, 404);
    }
  });
  app.get("/api/hosts/:host/fs/list", async (c) => {
    const cwd = path.parse(c.req.query("cwd"));
    const dir = c.req.query("path") || ".";
    const { driver } = hosts.get(c.req.param("host"));
    try {
      const result = await driver.listDirectory(cwd, dir);
      const entries = (result.entries ?? [])
        .map((e) => ({ name: e.name, path: e.path, kind: e.kind, size: e.size }))
        .sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name, undefined, { numeric: true }) : a.kind === "directory" ? -1 : 1));
      return c.json({ path: result.path, entries: entries.slice(0, MAX_ENTRIES), truncated: entries.length > MAX_ENTRIES });
    } catch (error) {
      return c.json({ error: errorMessage(error, "Directory unavailable") }, 404);
    }
  });
  app.get("/api/hosts/:host/fs/stat", async (c) => {
    const cwd = path.parse(c.req.query("cwd"));
    const file = path.parse(c.req.query("path"));
    const { driver } = hosts.get(c.req.param("host"));
    const paths = /^(?:[a-z]:[\\/]|\\\\)/i.test(cwd) ? win32 : posix;
    const relative = paths.relative(cwd, paths.resolve(cwd, file));
    const missing = { exists: false, isDirectory: false, size: null };
    if (paths.isAbsolute(relative) || relative === ".." || relative.startsWith(".." + paths.sep))
      return c.json(missing);
    // As with /fs/read and /fs/list, the daemon checks the resolved directory against cwd.
    // A parent listing gives us metadata only, on either a local or a remote host.
    try {
      const parent = relative ? paths.dirname(relative) : ".";
      const result = await driver.listDirectory(cwd, parent);
      if (!relative) return c.json({ exists: true, isDirectory: true, size: null });
      const entry = result.entries.find((entry) => entry.name === paths.basename(relative));
      if (!entry) return c.json(missing);
      const isDirectory = entry.kind === "directory";
      return c.json({ exists: true, isDirectory, size: isDirectory ? null : entry.size });
    } catch {
      return c.json(missing);
    }
  });
  const isTooLarge = (error: unknown) => /too large|maxBytes|exceeds/i.test(error instanceof Error ? error.message : String(error ?? ""));
  app.get("/api/hosts/:host/fs/resolve", async (c) => {
    const cwd = path.parse(c.req.query("cwd"));
    const file = path.parse(c.req.query("path")).replaceAll("\\", "/");
    const hostId = c.req.param("host");
    const windows = /^(?:[a-z]:[\\/]|\\\\)/i.test(cwd);
    const paths = windows ? win32 : posix;
    const invalid = () => c.json({ error: "Invalid workspace path" }, 400);
    const withoutDrive = windows ? file.replace(/^[a-z]:\//i, "") : file;
    if (file.startsWith("//") || withoutDrive.includes(":") || file.split("/").some(part =>
      /^\.\. *$/.test(part) || /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(part)
    )) return invalid();
    const relative = paths.relative(cwd, paths.resolve(cwd, file));
    if (!relative || paths.isAbsolute(relative) || relative === ".." || relative.startsWith(".." + paths.sep)) return invalid();
    const { driver } = hosts.get(hostId);
    const query = relative.replaceAll("\\", "/");
    try {
      const { entries } = await driver.listDirectory(cwd, paths.dirname(relative));
      if (entries.some(e => e.kind !== "directory" && e.name === paths.basename(relative)))
        return c.json({ status: "exact", path: query });
    } catch { /* The requested parent may itself be a suffix. */ }
    const files = (await workspaceFiles(hostId, cwd)).map(p => p.replaceAll("\\", "/"));
    if (files.includes(query)) return c.json({ status: "exact", path: query });
    for (const fold of [false, true]) {
      const suffix = fold ? query.toLowerCase() : query;
      const candidates = files.filter(p => {
        const name = fold ? p.toLowerCase() : p;
        return name === suffix || name.endsWith("/" + suffix);
      }).slice(0, 12);
      if (candidates.length === 1) return c.json({ status: "unique", path: candidates[0] });
      if (candidates.length) return c.json({ status: "ambiguous", candidates });
    }
    return c.json({ status: "missing" });
  });

  app.get("/api/hosts/:host/fs/pdf", async (c) => {
    const cwd = path.parse(c.req.query("cwd"));
    const file = path.parse(c.req.query("path"));
    const limit = 16 * 1024 * 1024;
    // Allow inline text errors under the same frame policy as the PDF. This avoids
    // reading the entire file twice over a remote daemon just to validate its header.
    c.header("Content-Security-Policy", "default-src 'none'; frame-ancestors 'self'");
    c.header("Cache-Control", "private, no-store");
    c.header("X-Content-Type-Options", "nosniff");
    const invalid = () => c.text("Expected a PDF file", 415);
    const large = () => c.text("PDF exceeds 16 MB preview limit", 413);
    if (!/\.pdf$/i.test(file)) return invalid();
    try {
      const result = await hosts.get(c.req.param("host")).driver.readFile(cwd, file, undefined, limit + 1);
      if (result.size > limit || result.bytes.length > limit) return large();
      if (Buffer.from(result.bytes.subarray(0, 5)).toString("latin1") !== "%PDF-") return invalid();
      const name = file.split(/[\\/]/).pop()!.replace(/[^a-z0-9_. -]/gi, "_");
      return c.body(result.bytes as Uint8Array<ArrayBuffer>, 200, {
        "Content-Type": "application/pdf",
        "Content-Disposition": `inline; filename="${name}"`,
      });
    } catch (error) {
      return isTooLarge(error) ? large() : c.text("PDF unavailable", 404);
    }
  });

  app.get("/api/hosts/:host/fs/read", async (c) => {
    const cwd = path.parse(c.req.query("cwd"));
    const file = path.parse(c.req.query("path"));
    const { driver } = hosts.get(c.req.param("host"));
    const preview = /\.(html?|svg)$/i.test(file);
    const limit = preview ? 5 * MAX_TEXT_BYTES : MAX_TEXT_BYTES;
    try {
      const result = await driver.readFile(cwd, file, undefined, limit + 1);
      if (preview && (result.size > limit || result.bytes.length > limit)) return c.json({ error: "Preview exceeds 5 MB" }, 413);
      const text = preview || result.kind === "text" ? new TextDecoder().decode(result.bytes.subarray(0, limit)) : undefined;
      return c.json({
        path: result.path,
        kind: result.kind,
        mime: result.mime,
        size: result.size,
        modifiedAt: result.modifiedAt,
        ...(text !== undefined ? { text, truncated: result.size > limit || result.bytes.length > limit } : {}),
      });
    } catch (error) {
      if (isTooLarge(error)) return c.json({ error: "File is too large to preview" }, 413);
      return c.json({ error: errorMessage(error, "File unavailable") }, 404);
    }
  });
  app.get("/api/hosts/:host/fs/download", async (c) => {
    const cwd = path.parse(c.req.query("cwd"));
    const file = path.parse(c.req.query("path"));
    const { driver } = hosts.get(c.req.param("host"));
    try {
      const result = await driver.readFile(cwd, file, undefined, MAX_DOWNLOAD_BYTES + 1);
      if (result.size > MAX_DOWNLOAD_BYTES) return c.json({ error: "File exceeds 32 MB download limit" }, 413);
      const rawName = (result.path.split("/").pop() || "download").replace(/[\r\n"\\]/g, "_");
      const asciiName = rawName.replace(/[^\x20-\x7e]/g, "_") || "download";
      const encoded = encodeURIComponent(rawName);
      return c.body(result.bytes as Uint8Array<ArrayBuffer>, 200, {
        "Content-Type": result.mime || "application/octet-stream",
        "Content-Disposition": `attachment; filename="${asciiName}"; filename*=UTF-8''${encoded}`,
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, no-store",
      });
    } catch (error) {
      if (isTooLarge(error)) return c.json({ error: "File exceeds 32 MB download limit" }, 413);
      return c.json({ error: errorMessage(error, "File unavailable") }, 404);
    }
  });
  app.get("/api/hosts/:host/fs/raw", async (c) => {
    const cwd = path.parse(c.req.query("cwd"));
    const file = path.parse(c.req.query("path"));
    const mime = imageMime(file);
    if (!mime) return c.json({ error: "Only images can be opened raw" }, 415);
    const { driver } = hosts.get(c.req.param("host"));
    try {
      const result = await driver.readFile(cwd, file, undefined, MAX_IMAGE_BYTES);
      return c.body(result.bytes as Uint8Array<ArrayBuffer>, 200, { "Content-Type": mime, "Cache-Control": "private, max-age=60" });
    } catch {
      return c.json({ error: "Image unavailable" }, 404);
    }
  });
}
