import { spawn } from "node:child_process";
import { accessSync, constants, realpathSync, statSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, join, resolve as resolvePath } from "node:path";
import { stripVTControlCharacters } from "node:util";

const HELP_TIMEOUT_MS = 5_000;
const MODELS_TIMEOUT_MS = 8_000;
const DEFAULT_COMPLETE_TIMEOUT_MS = 25_000;
const DEFAULT_MAX_RESPONSE_BYTES = 64 * 1024;
const MAX_PROBE_STDOUT_BYTES = 512 * 1024;
const MAX_STDERR_BYTES = 8 * 1024;
const MAX_CONCURRENT_RUNS = 2;
const MAX_QUEUED_RUNS = 4;
const SIGKILL_GRACE_MS = 1_000;
const HELP_CACHE_TTL_MS = 5 * 60_000;

const MANDATORY_ISOLATION_FLAGS = [
  "--no-session",
  "--no-tools",
  "--no-extensions",
  "--system-prompt",
  "--thinking",
] as const;

const OPTIONAL_ISOLATION_FLAGS = [
  "--no-mcp",
  "--no-skills",
  "--no-prompt-templates",
  "--no-themes",
  "--no-context-files",
  "--no-approve",
  "--offline",
] as const;

const PROBE_ISOLATION_FLAGS = [
  "--no-extensions",
  "--no-mcp",
  "--no-skills",
  "--no-prompt-templates",
  "--no-themes",
  "--no-context-files",
  "--no-approve",
  "--offline",
] as const;

export interface PiCliStatus {
  available: boolean;
  version?: string;
  models: string[];
  modelsError?: string;
  error?: string;
}

export interface PiAvailabilityCheck {
  available: boolean;
  error?: string;
}

export interface PiCompletionRequest {
  instruction: string;
  input: string;
  model: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  maxResponseBytes?: number;
}

export interface PiRunner {
  detect(): Promise<PiCliStatus>;
  checkAvailable?(model?: string): Promise<PiAvailabilityCheck>;
  complete(request: PiCompletionRequest): Promise<string>;
}

export class PiCliError extends Error {
  readonly status: 400 | 502 | 504;
  constructor(message: string, status: 400 | 502 | 504 = 502) {
    super(message);
    this.status = status;
  }
}

/** Validates an optional Pi `--model` value (empty means Pi's configured default). */
export function isValidPiModel(model: string): boolean {
  if (model === "") return true;
  if (model.startsWith("-") || model.length > 200) return false;
  return /^[a-zA-Z0-9._:@/-]+$/.test(model);
}

/** Extracts supported CLI flags (`--foo`, `-p`) from `pi --help` output. */
export function parsePiHelpFlags(helpText: string): Set<string> {
  const clean = stripVTControlCharacters(helpText);
  const flags = new Set<string>();
  for (const match of clean.matchAll(/(?:^|[\s,(])(--[a-z0-9][a-z0-9-]*|-p)(?=[\s,)[]|$)/gm)) {
    if (match[1]) flags.add(match[1]);
  }
  return flags;
}

/**
 * Parses tabular `pi --list-models` output into deduplicated `provider/model` identifiers.
 * Requires the `provider  model` table header so prose diagnostics are never mistaken for models.
 */
export function parsePiListModels(output: string): string[] {
  const seen = new Set<string>();
  const models: string[] = [];
  let inTable = false;
  let minColumns = 2;
  for (const rawLine of stripVTControlCharacters(output).split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const cols = line.split(/\s+/);
    if (cols.length < 2) continue;
    const [provider, model] = cols;
    if (!provider || !model) continue;
    if (!inTable) {
      if (provider.toLowerCase() === "provider" && model.toLowerCase() === "model") {
        inTable = true;
        minColumns = cols.length >= 3 ? 3 : 2;
      }
      continue;
    }
    if (cols.length < minColumns) continue;
    if (provider.startsWith("-") || model.startsWith("-")) continue;
    if (/[.!?:;]$/.test(provider) || /[.!?;]$/.test(model)) continue;
    const id = `${provider}/${model}`;
    if (!isValidPiModel(id) || seen.has(id)) continue;
    seen.add(id);
    models.push(id);
  }
  return models;
}

/** Maps raw CLI stderr into a safe, static user-facing error without echoing secrets or paths. */
export function classifyPiError(stderr: string): string {
  const clean = stripVTControlCharacters(stderr);
  if (/model\b.*not found|unknown model|invalid model/i.test(clean)) {
    return "Selected Pi model was not found. Pick an available model in Settings.";
  }
  if (/not authenticated|no api key|unauthorized|invalid api key|authentication|please log ?in|credentials|401\b|403\b/i.test(clean)) {
    return "Pi CLI authentication failed. Sign in with `pi auth` on this server.";
  }
  if (/rate limit|too many requests|quota|insufficient|credit|429\b/i.test(clean)) {
    return "Pi provider rate limit or quota exceeded.";
  }
  return "Pi CLI failed to generate a response.";
}

function isExecutableFile(filePath: string): boolean {
  if (!filePath || filePath.includes("\0")) return false;
  if (process.platform === "win32" && /\.(cmd|bat)$/i.test(filePath)) return false;
  try {
    const stat = statSync(filePath);
    if (!stat.isFile()) return false;
    accessSync(filePath, process.platform === "win32" ? constants.F_OK : constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolves the local `pi` executable to an absolute file path from `LITEPASEO_PI_PATH`, `PATH`,
 * or common user/system install locations (useful under systemd or LaunchAgent services).
 */
export function resolvePiBinary(env: NodeJS.ProcessEnv = process.env): { path: string | null; error?: string } {
  const explicit = env.LITEPASEO_PI_PATH?.trim();
  if (explicit) {
    if (explicit.includes("\0")) {
      return { path: null, error: "LITEPASEO_PI_PATH is invalid." };
    }
    const absolute = resolvePath(explicit);
    if (process.platform === "win32" && /\.(cmd|bat)$/i.test(absolute)) {
      return { path: null, error: "LITEPASEO_PI_PATH cannot use .cmd/.bat shell wrappers." };
    }
    if (isExecutableFile(absolute)) return { path: absolute };
    return { path: null, error: "LITEPASEO_PI_PATH does not point to an executable file." };
  }

  const names = process.platform === "win32" ? ["pi.exe", "pi"] : ["pi"];
  const dirs: string[] = [];
  for (const entry of (env.PATH ?? "").split(delimiter)) {
    const dir = entry.trim();
    if (dir) {
      const absDir = resolvePath(dir);
      if (!dirs.includes(absDir)) dirs.push(absDir);
    }
  }
  const home = env.HOME?.trim() || homedir();
  const fallbackDirs = process.platform === "win32"
    ? [join(home, ".pi", "agent", "bin"), join(home, ".local", "bin")]
    : [join(home, ".pi", "agent", "bin"), join(home, ".local", "bin"), "/opt/homebrew/bin", "/usr/local/bin"];
  for (const dir of fallbackDirs) {
    const absDir = resolvePath(dir);
    if (!dirs.includes(absDir)) dirs.push(absDir);
  }

  for (const dir of dirs) {
    for (const name of names) {
      const candidate = join(dir, name);
      if (isExecutableFile(candidate)) return { path: candidate };
    }
  }
  return { path: null, error: "Pi CLI (pi) was not found on this server." };
}

function binaryFingerprint(bin: string): string {
  try {
    const real = realpathSync(bin);
    const stat = statSync(real);
    return `${real}:${stat.size}:${stat.mtimeMs}`;
  } catch {
    return bin;
  }
}

function childEnv(bin: string, env: NodeJS.ProcessEnv, isolatedAgentDir?: string): NodeJS.ProcessEnv {
  const sanitized: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) continue;
    if (key.startsWith("LITEPASEO_")) continue;
    sanitized[key] = value;
  }
  const extraDirs = [dirname(bin), dirname(process.execPath)].filter(Boolean);
  const current = (sanitized.PATH ?? "").split(delimiter).filter(Boolean);
  for (const dir of extraDirs) {
    if (!current.includes(dir)) current.push(dir);
  }
  sanitized.PATH = current.join(delimiter);
  sanitized.PI_OFFLINE = "1";
  if (isolatedAgentDir) sanitized.PI_CODING_AGENT_DIR = isolatedAgentDir;
  return sanitized;
}

function parseVersionLine(raw: string): string | undefined {
  const first = stripVTControlCharacters(raw)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean);
  if (!first) return undefined;
  const match = first.match(/\b\d+\.\d+\.\d+(?:[-+][a-zA-Z0-9.-]+)?\b/);
  return match?.[0]?.slice(0, 40);
}

class ConcurrencyGate {
  private active = 0;
  private readonly queue: { resolve: () => void; reject: (err: unknown) => void; signal?: AbortSignal; onAbort?: () => void }[] = [];
  private readonly maxActive: number;
  private readonly maxQueued: number;

  constructor(maxActive: number, maxQueued: number) {
    this.maxActive = maxActive;
    this.maxQueued = maxQueued;
  }

  acquire(signal?: AbortSignal): Promise<() => void> {
    if (signal?.aborted) {
      return Promise.reject(abortError(signal.reason));
    }
    if (this.active < this.maxActive) {
      this.active++;
      return Promise.resolve(() => this.release());
    }
    if (this.queue.length >= this.maxQueued) {
      return Promise.reject(new PiCliError("Pi CLI is busy; try again shortly.", 502));
    }
    return new Promise((resolve, reject) => {
      const entry: (typeof this.queue)[number] = {
        resolve: () => {
          if (entry.onAbort && signal) signal.removeEventListener("abort", entry.onAbort);
          this.active++;
          resolve(() => this.release());
        },
        reject,
        signal,
      };
      if (signal) {
        entry.onAbort = () => {
          const idx = this.queue.indexOf(entry);
          if (idx >= 0) this.queue.splice(idx, 1);
          reject(abortError(signal.reason));
        };
        signal.addEventListener("abort", entry.onAbort, { once: true });
      }
      this.queue.push(entry);
    });
  }

  private release() {
    this.active = Math.max(0, this.active - 1);
    const next = this.queue.shift();
    if (next) next.resolve();
  }
}

function abortError(reason?: unknown): Error {
  if (reason instanceof PiCliError) return reason;
  return Object.assign(new Error("Aborted"), { name: "AbortError" });
}

async function withScratchDir<T>(fn: (scratchDir: string) => Promise<T>): Promise<T> {
  const scratchDir = await mkdtemp(join(tmpdir(), "litepaseo-pi-"));
  try {
    return await fn(scratchDir);
  } finally {
    await rm(scratchDir, { recursive: true, force: true }).catch(() => {});
  }
}

function awaitWithSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(abortError(signal.reason));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortError(signal.reason));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => { signal.removeEventListener("abort", onAbort); resolve(value); },
      (error) => { signal.removeEventListener("abort", onAbort); reject(error); },
    );
  });
}

export function createPiRunner(env: NodeJS.ProcessEnv = process.env): PiRunner {
  const gate = new ConcurrencyGate(MAX_CONCURRENT_RUNS, MAX_QUEUED_RUNS);
  let cachedHelp: { fingerprint: string; expiresAt: number; flags: Set<string> } | null = null;
  const inFlightHelp = new Map<string, Promise<Set<string>>>();
  let inFlightDetect: Promise<PiCliStatus> | null = null;

  function probeFlags(
    bin: string,
    signal?: AbortSignal,
    refresh = false,
  ): Promise<Set<string>> {
    const fingerprint = binaryFingerprint(bin);
    if (!refresh && cachedHelp && cachedHelp.fingerprint === fingerprint && Date.now() < cachedHelp.expiresAt) {
      return Promise.resolve(cachedHelp.flags);
    }
    let shared = inFlightHelp.get(fingerprint);
    if (!shared) {
      shared = withScratchDir(async (scratchDir) => {
        const probeEnv = childEnv(bin, env, scratchDir);
        const output = await runSubprocess(bin, ["--help"], scratchDir, probeEnv, {
          timeoutMs: HELP_TIMEOUT_MS,
          maxResponseBytes: MAX_PROBE_STDOUT_BYTES,
        });
        const flags = parsePiHelpFlags(output);
        cachedHelp = { fingerprint, expiresAt: Date.now() + HELP_CACHE_TTL_MS, flags };
        return flags;
      }).finally(() => {
        if (inFlightHelp.get(fingerprint) === shared) inFlightHelp.delete(fingerprint);
      });
      shared.catch(() => {});
      inFlightHelp.set(fingerprint, shared);
    }
    return awaitWithSignal(shared, signal);
  }

  function assertSafeHeadless(flags: Set<string>, model = "") {
    const hasPrint = flags.has("-p") || flags.has("--print");
    const missing: string[] = MANDATORY_ISOLATION_FLAGS.filter((flag) => !flags.has(flag));
    if (!hasPrint) missing.unshift("--print");
    if (missing.length) {
      throw new PiCliError(
        `Installed Pi CLI does not support required isolated headless flags (${missing.join(", ")}).`,
        502,
      );
    }
    if (model && !flags.has("--model")) {
      throw new PiCliError("Installed Pi CLI does not support selecting a model (--model).", 502);
    }
  }

  async function runDetect(): Promise<PiCliStatus> {
    const resolved = resolvePiBinary(env);
    if (!resolved.path) return { available: false, models: [], error: resolved.error };
    const bin = resolved.path;
    return withScratchDir(async (scratchDir) => {
      let flags: Set<string>;
      try {
        flags = await probeFlags(bin, undefined, true);
        assertSafeHeadless(flags);
      } catch (error) {
        cachedHelp = null;
        return {
          available: false,
          models: [],
          error: error instanceof PiCliError ? error.message : "Could not inspect Pi CLI.",
        };
      }

      const isolationArgs = PROBE_ISOLATION_FLAGS.filter((flag) => flags.has(flag));
      const versionEnv = childEnv(bin, env, scratchDir);
      const listEnv = childEnv(bin, env);
      const [versionResult, modelsResult] = await Promise.allSettled([
        runSubprocess(bin, ["--version", ...isolationArgs], scratchDir, versionEnv, {
          timeoutMs: HELP_TIMEOUT_MS,
          maxResponseBytes: 16 * 1024,
        }),
        flags.has("--list-models")
          ? runSubprocess(bin, ["--list-models", ...isolationArgs], scratchDir, listEnv, {
              timeoutMs: MODELS_TIMEOUT_MS,
              maxResponseBytes: MAX_PROBE_STDOUT_BYTES,
            })
          : Promise.resolve(""),
      ]);

      const version = versionResult.status === "fulfilled" ? parseVersionLine(versionResult.value) : undefined;
      if (modelsResult.status === "rejected") {
        return {
          available: true,
          ...(version ? { version } : {}),
          models: [],
          modelsError: "Could not list Pi models; you can still enter a model name manually.",
        };
      }
      const models = parsePiListModels(modelsResult.value);
      return { available: true, ...(version ? { version } : {}), models };
    });
  }

  return {
    detect(): Promise<PiCliStatus> {
      if (!inFlightDetect) {
        inFlightDetect = runDetect().finally(() => {
          inFlightDetect = null;
        });
      }
      return inFlightDetect;
    },

    async checkAvailable(model = ""): Promise<PiAvailabilityCheck> {
      if (!isValidPiModel(model)) {
        return { available: false, error: "Model name contains unsupported characters." };
      }
      const resolved = resolvePiBinary(env);
      if (!resolved.path) return { available: false, error: resolved.error };
      try {
        const flags = await probeFlags(resolved.path);
        assertSafeHeadless(flags, model);
        return { available: true };
      } catch (error) {
        cachedHelp = null;
        return {
          available: false,
          error: error instanceof PiCliError ? error.message : "Could not inspect Pi CLI.",
        };
      }
    },

    async complete(request: PiCompletionRequest): Promise<string> {
      if (!isValidPiModel(request.model)) {
        throw new PiCliError("Model name contains unsupported characters.", 400);
      }
      const timeoutMs = request.timeoutMs ?? DEFAULT_COMPLETE_TIMEOUT_MS;
      const deadlineController = new AbortController();
      const deadlineTimer = setTimeout(
        () => deadlineController.abort(new PiCliError("Pi CLI request timed out", 504)),
        timeoutMs,
      );
      deadlineTimer.unref?.();
      const combinedSignal = request.signal
        ? AbortSignal.any([request.signal, deadlineController.signal])
        : deadlineController.signal;

      try {
        const release = await gate.acquire(combinedSignal);
        try {
          const resolved = resolvePiBinary(env);
          if (!resolved.path) {
            throw new PiCliError(resolved.error ?? "Pi CLI (pi) was not found on this server.", 502);
          }
          const bin = resolved.path;
          const runEnv = childEnv(bin, env);

          let flags: Set<string>;
          try {
            flags = await probeFlags(bin, combinedSignal);
          } catch (error) {
            cachedHelp = null;
            if (error instanceof PiCliError) throw error;
            if ((error as Error)?.name === "AbortError") throw error;
            throw new PiCliError("Could not inspect Pi CLI.", 502);
          }
          assertSafeHeadless(flags, request.model);

          return await withScratchDir(async (scratchDir) => {
            const args: string[] = [
              flags.has("-p") ? "-p" : "--print",
              "--no-session",
              "--no-tools",
              "--no-extensions",
            ];
            for (const flag of OPTIONAL_ISOLATION_FLAGS) {
              if (flags.has(flag)) args.push(flag);
            }
            args.push("--thinking", "off");
            if (request.model) args.push("--model", request.model);
            args.push("--system-prompt", request.instruction);

            return await runSubprocess(bin, args, scratchDir, runEnv, {
              input: request.input,
              signal: combinedSignal,
              timeoutMs,
              maxResponseBytes: request.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES,
            });
          });
        } finally {
          release();
        }
      } finally {
        clearTimeout(deadlineTimer);
      }
    },
  };
}

function killProcessTree(child: ReturnType<typeof spawn>, signal: NodeJS.Signals) {
  // Always signal the detached process group on POSIX even if the leader already exited,
  // so stubborn descendants holding stdout open or surviving SIGTERM are still terminated.
  if (process.platform !== "win32" && typeof child.pid === "number" && child.pid > 0) {
    try {
      process.kill(-child.pid, signal);
    } catch {
      // ESRCH when the entire process group is already gone.
    }
    if (child.exitCode === null) {
      try { child.kill(signal); } catch { /* Already exited. */ }
    }
    return;
  }
  if (child.exitCode === null) {
    try { child.kill(signal); } catch { /* Already exited. */ }
  }
}

interface SubprocessOptions {
  input?: string;
  signal?: AbortSignal;
  timeoutMs: number;
  maxResponseBytes: number;
}

/**
 * Runs a subprocess in an isolated process group with bounded stdout/stderr, reliable SIGTERM ->
 * SIGKILL escalation, and guaranteed process reaping before the returned promise settles.
 */
function runSubprocess(
  bin: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  options: SubprocessOptions,
): Promise<string> {
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(abortError(options.signal.reason));
      return;
    }

    const hasInput = options.input !== undefined;
    const child = spawn(bin, args, {
      cwd,
      env,
      shell: false,
      detached: process.platform !== "win32",
      stdio: [hasInput ? "pipe" : "ignore", "pipe", "pipe"],
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let settled = false;
    let terminationError: Error | null = null;
    let terminating = false;
    let killTimer: ReturnType<typeof setTimeout> | undefined;

    const terminate = (err: Error) => {
      if (!terminationError) terminationError = err;
      if (terminating) return;
      terminating = true;
      killProcessTree(child, "SIGTERM");
      killTimer = setTimeout(() => {
        killProcessTree(child, "SIGKILL");
      }, SIGKILL_GRACE_MS);
      killTimer.unref?.();
    };

    const onAbort = () => {
      terminate(abortError(options.signal?.reason));
    };

    const timeout = setTimeout(() => {
      terminate(new PiCliError("Pi CLI request timed out", 504));
    }, options.timeoutMs);
    timeout.unref?.();

    if (options.signal) options.signal.addEventListener("abort", onAbort, { once: true });

    const finishAfterExit = (err: Error | null, value?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (killTimer) clearTimeout(killTimer);
      if (options.signal) options.signal.removeEventListener("abort", onAbort);
      if (err) reject(err);
      else resolve(value ?? "");
    };

    if (hasInput && child.stdin) {
      child.stdin.on("error", () => { /* Ignore EPIPE if child exits before reading stdin. */ });
      child.stdin.end(options.input, "utf8");
    }

    child.stdout?.on("data", (chunk: Buffer) => {
      if (terminating) return;
      stdoutBytes += chunk.byteLength;
      if (stdoutBytes > options.maxResponseBytes) {
        terminate(new PiCliError("AI service response was too large", 502));
        return;
      }
      stdoutChunks.push(chunk);
    });

    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderrBytes >= MAX_STDERR_BYTES) return;
      const keep = chunk.subarray(0, MAX_STDERR_BYTES - stderrBytes);
      stderrBytes += keep.byteLength;
      stderrChunks.push(keep);
    });

    child.on("error", () => {
      finishAfterExit(terminationError ?? new PiCliError("Could not start Pi CLI.", 502));
    });

    child.on("close", (code) => {
      if (terminating) {
        // Ensure any detached descendant that closed its pipes before SIGKILL is also reaped.
        killProcessTree(child, "SIGKILL");
      }
      if (terminationError) {
        finishAfterExit(terminationError);
        return;
      }
      if (code !== 0) {
        const stderr = Buffer.concat(stderrChunks).toString("utf8");
        finishAfterExit(new PiCliError(classifyPiError(stderr), 502));
        return;
      }
      finishAfterExit(null, Buffer.concat(stdoutChunks).toString("utf8"));
    });
  });
}
