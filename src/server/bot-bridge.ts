import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { posix } from "node:path";
import { z } from "zod";
import type { AgentSummary, BotConfig } from "../shared/wire.ts";
import { bridgeScript, scriptHash } from "./bot-bridge-script.ts";
import { parseCommand, type BotCommands } from "./bot-commands.ts";
import { createRemoteEntry, writeRemoteFile } from "./bot-repo.ts";
import type { Driver, Hosts } from "./hosts.ts";
import { logEvent } from "./log-event.ts";
import type { Store } from "./store.ts";

const base = ".local/bridge", script = ".local/bin/lpbot.mjs", maxBytes = 1_048_576;
const MAX_CONCURRENT_REQUESTS = 4;
const HOUR = 3_600_000;
const envelope = z.object({ id: z.string(), agentId: z.string().min(1), sessionNonce: z.string(), proof: z.string().optional(),
  scriptHash: z.string().optional(), argv: z.array(z.string()), stdin: z.string().default("") });
type Request = z.infer<typeof envelope>;
type Response = { id: string; exitCode: number; stdout: string; stderr: string };
interface Session {
  driver: Driver;
  config: BotConfig;
  cwd: string;
  generation: number;
  nonce: string;
  handle?: ReturnType<Driver["observeFile"]>;
  retry?: ReturnType<typeof setTimeout>;
  cleanupTimer?: ReturnType<typeof setInterval>;
  scriptSync?: Promise<void>;
  delay: number;
  ready: boolean;
  synced: boolean;
}
function equal(a: string, b: string) {
  const left = Buffer.from(a), right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}
const nonce = () => randomBytes(32).toString("hex");
const failure = (id: string, error: unknown): Response => ({ id, exitCode: 1, stdout: "",
  stderr: (error instanceof z.ZodError ? "Invalid bridge request" : error instanceof Error ? error.message : String(error)) + "\n" });
async function remove({ driver, cwd }: Session, path: string) {
  const result = await driver.deleteFileEntry({ cwd, path });
  if (result.success !== true) throw new Error(result.error || `Could not remove ${path}`);
}
async function ensure({ driver, cwd }: Session, path: string, kind: "directory" | "file") {
  const { entries } = await driver.listDirectory(cwd, posix.dirname(path));
  const existing = entries.find(e => e.name === posix.basename(path));
  if (!existing) await createRemoteEntry(driver, cwd, path, kind);
  else if (existing.kind !== kind) throw new Error(`Expected a ${kind} at ${path}`);
}
async function syncScript(s: Session) {
  await ensure(s, script, "file");
  const file = await s.driver.readFile(s.cwd, script, undefined, maxBytes);
  if (Buffer.from(file.bytes).toString("utf8") !== bridgeScript) await writeRemoteFile(s.driver, s.cwd, script, bridgeScript, file);
}
async function writeNonce(s: Session, value: string) {
  const path = `${base}/.session`;
  const file = await s.driver.readFile(s.cwd, path, undefined, maxBytes);
  return writeRemoteFile(s.driver, s.cwd, path, value, file);
}
export async function publishNewRemoteFile(driver: Driver, cwd: string, id: string, content: string) {
  const path = `${base}/res/${id}.tmp`;
  await createRemoteEntry(driver, cwd, path, "file");
  const lock = await driver.readFile(cwd, path, undefined, maxBytes);
  await writeRemoteFile(driver, cwd, path, content, lock);
  const result = await driver.renameFileEntry({ cwd, path, name: `${id}.json` });
  if (result.success !== true) throw new Error(result.error || "Could not publish bridge response");
}

export class BotBridge {
  private readonly hosts: Hosts;
  private readonly store: Store;
  private readonly commands: BotCommands;
  private readonly stops: (() => void)[];
  private config?: BotConfig;
  private session?: Session;
  private disposed = false;
  private setup = Promise.resolve();
  private sweep?: ReturnType<typeof setInterval>;
  private readonly inFlight = new Set<string>();
  private readonly awaitingReplay = new Set<string>();
  private morePending = false;
  private draining = false;
  private drainAgain = false;

  constructor(store: Store, hosts: Hosts, commands: BotCommands) {
    this.store = store; this.hosts = hosts; this.commands = commands;
    store.recoverBridgeRequests();
    this.stops = [hosts.onHostsChanged(() => this.connect()), hosts.onTransition((prev, next) => {
      if (this.session && (next ?? prev!).hostId === this.session.config.hostId) this.updateSweep();
    })];
  }
  configure(config?: BotConfig) {
    const old = this.session;
    this.config = config?.enabled ? config : undefined;
    this.disconnect();
    if (old && !this.config && this.hosts.state(old.config.hostId) === "connected")
      this.setup = this.setup.then(() => writeNonce(old, nonce())).then(() => {}, () => {});
    this.connect();
    return this.setup;
  }
  dispose() {
    this.disposed = true;
    for (const stop of this.stops) stop();
    this.disconnect();
  }
  private disconnect() {
    const s = this.session;
    this.session = undefined;
    clearInterval(this.sweep);
    this.sweep = undefined;
    clearTimeout(s?.retry);
    clearInterval(s?.cleanupTimer);
    this.awaitingReplay.clear();
    if (s?.handle) void s.handle.release().catch(() => {});
  }
  private connect() {
    const config = this.config;
    if (!config || this.disposed) return;
    const client = this.hosts.clients.get(config.hostId);
    if (!client?.connectionGeneration || this.hosts.state(config.hostId) !== "connected") return this.disconnect();
    const generation = client.connectionGeneration;
    const synced = generation === this.hosts.syncedGeneration(config.hostId);
    if (this.session?.generation === generation) {
      const before = this.session.synced;
      this.session.synced = synced;
      if (synced !== before) this.updateSweep();
      if (synced && !before && this.session.ready) this.wake(this.session);
      return;
    }
    this.disconnect();
    const s: Session = { config, generation, driver: client.driver, cwd: config.botCwd, nonce: nonce(), delay: 1000, ready: false, synced };
    this.session = s;
    this.start(s);
  }
  private valid(s: Session) {
    return this.session === s && s.ready && this.hosts.syncedGeneration(s.config.hostId) === s.generation;
  }
  private start(s: Session) {
    this.setup = this.setup.then(async () => {
      if (s !== this.session) return;
      if (!s.ready) {
        for (const path of [".local", ".local/bin", base, `${base}/req`, `${base}/res`]) {
          if (s !== this.session) return;
          await ensure(s, path, "directory");
        }
        await ensure(s, `${base}/wakeup`, "file");
        await ensure(s, `${base}/.session`, "file");
        await syncScript(s);
        if (s !== this.session) return;
        const written = await writeNonce(s, s.nonce);
        if (s !== this.session) return;
        const clockOffset = Date.parse(written.modifiedAt) - Date.now();
        await this.cleanup(s, Date.now() + clockOffset);
        if (s !== this.session) return;
        s.cleanupTimer = setInterval(() => {
          void this.cleanup(s, Date.now() + clockOffset).catch(() => logEvent("bot_bridge_cleanup_failed", {}));
        }, HOUR);
        s.cleanupTimer.unref();
        s.ready = true;
      }
      if (s !== this.session) return;
      const handle = s.driver.observeFile({ cwd: s.cwd, path: `${base}/wakeup` });
      s.handle = handle;
      const error = () => { if (s.handle === handle) this.retry(s); };
      void handle.ready.catch(error);
      handle.subscribe({
        snapshot: snapshot => {
          if (s.handle !== handle) return;
          if (snapshot.initial.status === "error") return error();
          s.delay = 1000;
          this.wake(s);
        },
        update: message => { if (s.handle === handle && message.type === "fs.file.update") this.wake(s); }, error,
      });
      this.updateSweep();
    }).catch(() => this.retry(s));
  }
  private retry(s: Session) {
    if (s !== this.session || s.retry) return;
    const old = s.handle;
    s.handle = undefined;
    if (old) void old.release().catch(() => {});
    s.retry = setTimeout(() => {
      s.retry = undefined;
      if (s === this.session) this.start(s);
    }, s.delay);
    s.retry.unref();
    s.delay = Math.min(30_000, s.delay * 2);
  }
  private async cleanup(s: Session, now: number) {
    if (!Number.isFinite(now)) return;
    for (const dir of ["req", "res"]) {
      const { entries } = await s.driver.listDirectory(s.cwd, `${base}/${dir}`);
      for (const e of entries) {
        const match = /^([0-9a-f-]{36})\.(json|tmp)$/.exec(e.name);
        if (s !== this.session) return;
        if (match && e.kind === "file" && !this.inFlight.has(match[1]) && now - Date.parse(e.modifiedAt) > HOUR)
          await remove(s, `${base}/${dir}/${e.name}`);
      }
    }
  }
  private running(a?: AgentSummary) {
    return !!a && (a.status === "running" || (a.status !== "initializing" && a.turnActive) || !!this.hosts.agentFacts(a.hostId, a.id)?.activeTurn);
  }
  private updateSweep() {
    const s = this.session;
    if (s && this.valid(s) && this.hosts.botAgents.snapshot().some(a => this.running(a))) {
      this.sweep ??= setInterval(() => this.wake(s), 3000);
      this.sweep.unref();
    } else { clearInterval(this.sweep); this.sweep = undefined; }
  }
  private wake(s: Session) {
    if (!this.valid(s)) { s.synced = false; return; }
    if (this.draining) { this.drainAgain = true; return; }
    if (this.inFlight.size >= MAX_CONCURRENT_REQUESTS) { this.morePending = true; return; }
    void this.drain(s);
  }
  private async drain(s: Session) {
    this.draining = true;
    this.drainAgain = this.morePending = false;
    try {
      const { entries } = await s.driver.listDirectory(s.cwd, `${base}/req`);
      if (!this.valid(s)) return;
      for (const entry of entries) {
        if (entry.kind !== "file" || !/^[0-9a-f-]{36}\.json$/.test(entry.name)) continue;
        const id = entry.name.slice(0, -5);
        if (this.inFlight.has(id) || this.awaitingReplay.has(id)) continue;
        if (this.inFlight.size >= MAX_CONCURRENT_REQUESTS) { this.morePending = true; break; }
        this.inFlight.add(id);
        void this.process(s, id).catch(() => {
          if (this.valid(s)) logEvent("bot_bridge_file_failed", { id });
        }).finally(() => {
          this.inFlight.delete(id);
          if ((this.drainAgain || this.morePending) && this.session) this.wake(this.session);
        });
      }
    } catch { this.retry(s); }
    finally {
      this.draining = false;
      if (this.drainAgain && this.session) this.wake(this.session);
    }
  }
  private enrollment(s: Session, req: Request) {
    if (!this.valid(s) || !equal(s.nonce, req.sessionNonce)) throw new Error("Invalid bridge session");
    const token = this.store.botAgentToken(req.agentId);
    const thread = token && this.store.botThread(token.workspaceId);
    if (!token || token.hostId !== s.config.hostId || token.revokedAt !== null || !thread || thread.hostId !== token.hostId ||
      thread.archivedAt !== null || thread.deletedAt !== null) throw new Error("Bot agent is not enrolled or thread archived");
    if (token.authMode !== "paseo_id_only") {
      if (token.authMode !== "cookie" || !token.cookieSecret || !req.proof ||
        !equal(createHmac("sha256", token.cookieSecret).update(`${req.id}:${s.nonce}`).digest("hex"), req.proof)) throw new Error("Invalid Bot proof");
    }
    return token;
  }
  private async authorize(s: Session, req: Request) {
    const t = this.enrollment(s, req);
    const a = this.hosts.botAgents.get(`${t.hostId}:${t.agentId}`);
    if (a?.workspaceId !== t.workspaceId || !this.running(a)) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const record = await Promise.race([s.driver.fetchAgent(t.agentId), new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 3000); })]);
        const agent = record?.agent;
        if (!agent || agent.id !== t.agentId || agent.workspaceId !== t.workspaceId || agent.archivedAt || (agent.status !== "running" && !agent.activeTurn))
          throw new Error("Bot agent has no confirmed running turn");
      } finally { clearTimeout(timer); }
    }
    this.enrollment(s, req);
    return { botHostId: t.hostId, botWorkspaceId: t.workspaceId, botAgentId: t.agentId };
  }
  private async process(s: Session, id: string) {
    const path = `${base}/req/${id}.json`;
    const file = await s.driver.readFile(s.cwd, path, undefined, maxBytes);
    if (!this.valid(s)) return;
    let response: Response, stale = false;
    try {
      if (file.size > maxBytes || file.size > file.bytes.length || file.kind !== "text") throw new Error("Invalid bridge file");
      const req = envelope.parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(file.bytes)));
      if (req.id !== id || Buffer.byteLength(req.stdin) > 262144) throw new Error("Invalid request ID or stdin length");
      const origin = await this.authorize(s, req);
      stale = req.scriptHash !== scriptHash;
      const input = parseCommand(req.argv);
      const key = input.key ? createHash("sha256").update(JSON.stringify([req.agentId, input.command, input.key])).digest("hex") : null;
      // A cached event receipt must be scoped as tightly as a fresh lookup, including after a Bot host switch.
      const command = input.command === "event" ? JSON.stringify(["event", origin.botHostId, input.id]) : input.command;
      const previous = this.store.claimBridgeRequest(id, key, origin.botWorkspaceId, req.agentId, command || "--help");
      if (previous) {
        // Another UUID claimed the same idempotency key. Re-scan after a receipt is committed, not in a busy loop.
        if (previous.status === "in_flight") { this.awaitingReplay.add(id); return; }
        if (!previous.response || previous.status === "uncertain") throw new Error("Outcome uncertain after restart; inspect the target before retrying.");
        response = { ...JSON.parse(previous.response), id };
      } else {
        try {
          const output = await this.commands.run(origin, input, req.stdin, () => this.enrollment(s, req));
          response = { id, exitCode: 0, stdout: (typeof output === "string" ? output : JSON.stringify(output)) + "\n", stderr: "" };
        } catch (error) { response = failure(id, error); }
        if (this.disposed) return;
        this.store.finishBridgeRequest(id, response.exitCode ? "error" : "done", JSON.stringify(response));
        if (this.awaitingReplay.size) {
          this.awaitingReplay.clear();
          this.morePending = true;
        }
      }
    } catch (error) { response = failure(id, error); }
    if (!this.valid(s)) return;
    const content = JSON.stringify(response);
    try { await publishNewRemoteFile(s.driver, s.cwd, id, content); }
    catch (error) {
      // A failed rename can leave a partial temp file, or a published response with an unacknowledged rename.
      const { entries } = await s.driver.listDirectory(s.cwd, `${base}/res`);
      const has = (ext: string) => entries.some(e => e.name === `${id}.${ext}` && e.kind === "file");
      if (has("tmp")) await remove(s, `${base}/res/${id}.tmp`);
      if (has("json")) {
        const existing = await s.driver.readFile(s.cwd, `${base}/res/${id}.json`, undefined, maxBytes);
        if (Buffer.from(existing.bytes).toString() !== content) throw error;
      } else await publishNewRemoteFile(s.driver, s.cwd, id, content);
    }
    if (!this.valid(s)) return;
    await remove(s, path);
    if (stale && this.valid(s)) {
      s.scriptSync ??= syncScript(s).catch(() => this.retry(s)).finally(() => { s.scriptSync = undefined; });
    }
  }
}
