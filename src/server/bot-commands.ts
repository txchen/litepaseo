import { randomUUID } from "node:crypto";
import { posix } from "node:path";
import { parseArgs } from "node:util";
import { z } from "zod";
import { BOARD_COLUMNS, type AgentSummary, type CardPatch, type MessageDeliveryMode } from "../shared/wire.ts";
import { addBoardCard, commentBoardCard, deleteBoardCard, updateCard } from "./board.ts";
import { formatBotOnce } from "./bot-cron.ts";
import { type BotDispatcher, checkInInterval, excerpt, platformFromPath, stripLocalAttachmentImages, type Origin } from "./bot-dispatcher.ts";
import type { BotScheduler } from "./bot-scheduler.ts";
import { supportsHostMessageQueue } from "./host-queue.ts";
import type { Driver, Hosts } from "./hosts.ts";
import { messageDeliveryModes } from "./message-delivery.ts";
import type { Store } from "./store.ts";

const scheduleTime = "--cron <expr> | --every <30m|2h|1d> | --once <iso|+30m|+2h|+1d>";
const scheduleOptions = "[--timezone <tz>] [--target dedicated|thread|current|new] [--thread <wsId>] [--provider <p>] [--model <m>] [--thinking <t>] [--mode <mode>]";
const boardColumn = `[--column ${BOARD_COLUMNS.join("|")}]`;
const boardFields = `${boardColumn} [--tag <t>]... [--tags <a,b>] [--description -|<text>]`;
export const catalog = [
  `board list ${boardColumn} [--tag <tag>] [--query <q>]`,
  "board show <id>",
  `board add --title <t> ${boardFields} [--link-current | --link-host <h> --link-agent <id>]`,
  `board update <id> [--title <t>] ${boardFields} [--clear-tags] [--link-current | --link-host <h> --link-agent <id> | --unlink]`,
  "board comment <id> (--text -|<text> | --stdin)",
  "board delete <id>",
  "schedule list",
  `schedule create --name <n> (${scheduleTime}) ${scheduleOptions} [--max-runs <n>] [--expires-at <iso>] --prompt -`,
  `schedule update <id> [--name <n>] [${scheduleTime}] ${scheduleOptions} [--max-runs <n|none>] [--expires-at <iso|none>] [--prompt -]`,
  "schedule pause <id>", "schedule resume <id>", "schedule delete <id>", "schedule run <id>", "schedule stop <id>",
  "hosts", "projects [--host <id|label>]",
  "project add --host <h> --cwd <path>", "project create --host <h> --parent <path> --name <dir>",
  "project clone --host <h> --repo <owner/repo> --target <path> [--protocol https|ssh]",
  "project rename --host <h> --project <id> --name <label>",
  "profiles --host <h>", "providers --host <h>",
  "workspaces [--host <h>] [--project <name>] [--query <q>]", "agents [--host <h>] [--workspace <id>]",
  "ls --host <h> --cwd <registered-root> [--path <relative-path>]",
  "read --host <h> --cwd <registered-root> --path <relative-path> [--max-bytes N]",
  "dispatch --host <h> (--project <name|id> | --cwd <registered-root>) [--workspace <id>] [--title <t>] [--worktree --branch <name> [--base <ref>]] --provider <p> [--model <m>] [--thinking <t>] [--mode <mode>] [--check-in <5m..6h>] [--no-notify] [--idempotency-key <k>] --prompt -",
  "send --host <h> --agent <id> [--behavior queue|steer|interrupt] [--no-notify] [--idempotency-key <k>] --prompt -",
  "event <id>",
  "dispatches [--project <name>] [--active] [--all-threads] [--limit 20]",
  "status --host <h> --agent <id> [--reply]", "activity --host <h> --agent <id> [--limit 20]", "sync-projects",
];
const switches = new Set(["help", "worktree", "no-notify", "stdin", "reply", "clear-tags", "link-current", "unlink", "active", "all-threads"]);
export function parseCommand(argv: string[]) {
  const [cmd, sub] = argv;
  const group = cmd === "project" || cmd === "schedule" || cmd === "board";
  const command = group && sub && !sub.startsWith("-") ? `${cmd} ${sub}` : cmd;
  const usages = catalog.filter(line => !command || command === "--help" || line === command || line.startsWith(command + " "));
  if (!usages.length) throw new Error("Unsupported command. See --help.");
  const options: Record<string, { type: "boolean" | "string"; multiple?: boolean }> = {};
  for (const flag of [...usages.join(" ").matchAll(/--([\w-]+)/g)].map(m => m[1]).concat("timeout", "help", "stdin"))
    options[flag] = { type: switches.has(flag) ? "boolean" : "string", multiple: flag === "tag" };
  const { values, positionals } = parseArgs({ args: argv, options, allowPositionals: true });
  const id = usages[0].startsWith(command + " <id>") && positionals.length === (group ? 3 : 2) ? positionals.pop() : undefined;
  if (positionals.join(" ") !== (command === "--help" ? "" : command ?? "")) throw new Error("Unexpected arguments");
  const flags = new Map<string, string>();
  for (const [name, value] of Object.entries(values)) {
    if (typeof value === "string" && (!value.trim() || value.includes("\0"))) throw new Error(`Invalid --${name}`);
    if (typeof value === "string") flags.set(name, value);
  }
  const tags = values.tag as string[] | undefined;
  if (tags?.some(tag => !tag.trim() || tag.includes("\0"))) throw new Error("Invalid --tag");
  const help = !command || values.help || (group && command === cmd) ? [
    "node .local/bin/lpbot.mjs <command> [--timeout <seconds>]", ...usages,
    "Use host ID or unique label. Read stdin (256 KiB) with --prompt -, --description - or --text -. --stdin is shorthand for --prompt - or --text -.",
    ...(usages.some(line => line.includes("--prompt")) ? ["Use --prompt-file <path> instead of --prompt - to read a local UTF-8 file (256 KiB)."] : []),
    ...(usages.some(line => line.startsWith("dispatch ")) ? [
      "Dispatch: pass a short task-specific --title (especially with --workspace) so each session tab has a distinct name; omit --title to let Paseo auto-title from the prompt.",
    ] : []),
    ...(usages.some(line => line.startsWith("board ")) ? [
      "Board: add defaults to Todo. Update replaces supplied tags or links; --clear-tags and --unlink remove them. Mark finished cards Done. Delete permanently removes a card and its comments.",
    ] : []),
  ].join("\n") : null;
  return { command, flags, values, help, id, tags, key: help ? undefined : flags.get("idempotency-key") };
}

function withValidationErrors<T>(run: () => T): T {
  try { return run(); }
  catch (error) {
    if (!(error instanceof z.ZodError)) throw error;
    throw new Error(error.issues.map(i => `${i.path.join(".") || "input"}: ${i.message}`).join("; "));
  }
}

function root(path: string) {
  const p = path.replaceAll("\\", "/");
  if (!/^(?:[a-z]:)?\//i.test(p) || p.startsWith("//") || p.includes("\0") || p.split("/").includes(".."))
    throw new Error("Expected a registered absolute project root without traversal");
  const normalized = posix.normalize(p).replace(/\/$/, "");
  return /^[a-z]:/i.test(p) ? normalized.toLowerCase() : normalized;
}
function relative(path: string) {
  const p = path.replaceAll("\\", "/");
  if (p.startsWith("~") || p.includes(":") || p.split("/").some(s => !s || /[. ]$/.test(s)))
    throw new Error("Expected a relative path without traversal");
  return p;
}
function number(value: string | undefined, fallback: number, cap: number) {
  const n = Number(value ?? fallback);
  if (!Number.isSafeInteger(n) || n < 1) throw new Error("Expected a positive integer");
  return Math.min(n, cap);
}
export function checkVersion(driver: Driver) {
  const version = driver.getLastServerInfoMessage?.()?.version ?? "";
  const [major, minor, patch] = version.replace(/^v/, "").split(".").map(x => parseInt(x, 10));
  return version === "main" || major > 0 || (major === 0 && (minor > 21 || (minor === 21 && patch >= 6)));
}
async function projects(hosts: Hosts, hostId: string) {
  const { projects } = await hosts.get(hostId).api.projects.list();
  return projects.filter(p => !hosts.isBotEntry(hostId, p)).map(p => ({ hostId, id: p.projectId,
    name: p.projectCustomName || p.projectDisplayName, rootPath: p.projectRootPath }));
}
function joined(hosts: Hosts, a: AgentSummary) {
  const w = hosts.workspaces.get(`${a.hostId}:${a.workspaceId}`);
  return { ...a, branch: w?.branch, pullRequest: w?.pullRequest, diffStat: w?.diffStat };
}

function resolveHost(all: ReturnType<Store["hosts"]>, selector: string) {
  const exact = all.find(h => h.id === selector);
  if (exact) return exact;
  const matches = all.filter(h => h.label === selector);
  if (!matches.length) throw new Error("Unknown host");
  if (matches.length > 1) throw new Error("Ambiguous host label. Use the ID.");
  return matches[0];
}

export class BotCommands {
  private readonly store: Store;
  private readonly hosts: Hosts;
  private readonly dispatcher: BotDispatcher;
  private readonly sync: () => Promise<void>;
  private readonly scheduler: BotScheduler;
  constructor(store: Store, hosts: Hosts, dispatcher: BotDispatcher, scheduler: BotScheduler, sync: () => Promise<void>) {
    this.store = store; this.hosts = hosts; this.dispatcher = dispatcher; this.scheduler = scheduler; this.sync = sync;
  }
  async run(origin: Origin, input: ReturnType<typeof parseCommand>, stdin: string, authorized: () => void) {
    const { command, flags, values, help } = input;
    if (help) return help;
    const get = (name: string) => {
      const value = flags.get(name);
      if (!value) throw new Error(`Missing --${name}`);
      return value;
    };
    if (command === "event") {
      if (!input.id) throw new Error("Missing event ID");
      const event = this.store.dispatchEvent(input.id, origin);
      if (!event) throw new Error("Dispatch event not found for this Bot agent");
      const attempts = event.attempts.map(({ reportExcerpt: _report, ...snapshot }) => snapshot);
      const current = attempts.map(({ dispatchId, targetHostId, targetAgentId, targetWorkspaceId }) => {
        const connected = !!this.hosts.syncedGeneration(targetHostId);
        const agent = connected && this.hosts.agents.get(`${targetHostId}:${targetAgentId}`);
        if (!agent || agent.workspaceId !== targetWorkspaceId) return { dispatchId, connected, state: null };
        const { state, status, branch, diffStat, pullRequest, contextUsed, contextMax, activityAt, pendingPermissions, lastError } = joined(this.hosts, agent);
        return {
          dispatchId, connected, state, status, branch, diffStat, pr: pullRequest,
          contextUsed, contextMax, activityAt,
          pendingPermissions: pendingPermissions.length, lastError,
        };
      });
      const otherActiveDispatches = this.store.dispatches({ botHostId: origin.botHostId, botWorkspaceId: origin.botWorkspaceId, activeOnly: true })
        .filter(d => d.botAgentId === origin.botAgentId && !attempts.some(a => a.dispatchId === d.id))
        .map(d => ({ dispatchId: d.id, targetHostId: d.targetHostId, targetProject: d.targetProject, outcome: d.outcome }));
      const untrustedWorkerReports = event.attempts.filter(a => a.reportExcerpt).map(({ dispatchId, reportExcerpt }) => ({ dispatchId, reportExcerpt }));
      const needActivity = event.kind === "check_in"
        || attempts.some(a => a.outcome === "uncertain" || a.outcome === "failed");
      const untrustedRecentActivity = needActivity
        ? (await Promise.all(attempts.map(async ({ dispatchId, targetHostId, targetAgentId, targetWorkspaceId, outcome }) => {
            if (event.kind !== "check_in" && outcome !== "uncertain" && outcome !== "failed") return null;
            if (!this.hosts.syncedGeneration(targetHostId)) return null;
            const agent = this.hosts.agents.get(`${targetHostId}:${targetAgentId}`);
            if (!agent || agent.workspaceId !== targetWorkspaceId) return null;
            let timer: ReturnType<typeof setTimeout> | undefined;
            try {
              const page = await Promise.race([
                this.hosts.get(targetHostId).driver.fetchAgentTimeline(targetAgentId, {
                  direction: "tail", projection: "projected", wholeTurns: false, limit: 8,
                }),
                new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 3000); timer.unref(); }),
              ]);
              if (!page?.entries?.length) return null;
              return {
                dispatchId,
                targetAgentId,
                entries: page.entries.slice(-8).map(({ timestamp, item }) => {
                  const raw = "text" in item && typeof item.text === "string"
                    ? item.text
                    : "message" in item && typeof item.message === "string"
                      ? item.message
                      : "";
                  const cleaned = raw ? stripLocalAttachmentImages(raw).text : "";
                  const name = item.type === "tool_call" && "name" in item && typeof item.name === "string" ? excerpt(item.name, 80) : undefined;
                  const status = item.type === "tool_call" && "status" in item && typeof item.status === "string" ? excerpt(item.status, 32) : undefined;
                  return {
                    timestamp,
                    type: item.type,
                    ...(name ? { name } : {}),
                    ...(status ? { status } : {}),
                    ...(cleaned ? { text: excerpt(cleaned, 240) } : {}),
                  };
                }),
              };
            } catch {
              return null;
            } finally {
              clearTimeout(timer);
            }
          }))).filter((item): item is NonNullable<typeof item> => item !== null)
        : [];
      return {
        ...event, attempts, current, otherActiveDispatches, untrustedWorkerReports,
        ...(untrustedRecentActivity.length ? { untrustedRecentActivity } : {}),
      };
    }
    if (command === "dispatches") {
      const limit = number(flags.get("limit"), 20, 100);
      const project = flags.get("project")?.trim().toLowerCase();
      const rows = this.store.dispatches({
        botHostId: origin.botHostId,
        botWorkspaceId: values["all-threads"] ? undefined : origin.botWorkspaceId,
        activeOnly: !!values.active,
        limit: project ? 200 : limit,
      });
      return rows
        .filter(d => !project || d.targetProject.toLowerCase() === project)
        .slice(0, limit)
        .map(d => {
          const view = this.dispatcher.view(d);
          return {
            dispatchId: view.id,
            botWorkspaceId: view.botWorkspaceId,
            targetHostId: view.targetHostId,
            hostLabel: view.hostLabel,
            targetProject: view.targetProject,
            targetWorkspaceId: view.targetWorkspaceId,
            targetAgentId: view.targetAgentId,
            title: view.title,
            outcome: view.outcome,
            state: view.state ?? null,
            connected: view.connected,
            branch: view.branch ?? null,
            diffStat: view.diffStat ?? null,
            pr: view.pullRequest ?? null,
            createdAt: view.createdAt,
            settledAt: view.settledAt,
            lastError: view.lastError,
            ...(view.lastHealthyCheckAt ? { lastHealthyCheckAt: view.lastHealthyCheckAt } : {}),
          };
        });
    }
    if (command.startsWith("board ")) return withValidationErrors(() => {
      const { id, tags } = input;
      const { column } = z.object({ column: z.enum(BOARD_COLUMNS).optional() }).parse({ column: flags.get("column") });
      if (command === "board list") {
        const query = flags.get("query")?.trim().toLowerCase();
        return this.store.board().cards.filter(card => (!column || card.column === column)
          && (!tags || tags.every(tag => card.tags?.some(t => t.toLowerCase() === tag.trim().toLowerCase())))
          && (!query || [card.title, card.description, ...(card.tags ?? [])].join(" ").toLowerCase().includes(query)))
          .map(({ id, title, column, tags, hostId, agentId, botWorkspaceId }) => ({ id, title, column, tags, hostId, agentId, botWorkspaceId }));
      }
      if (command !== "board add" && !id) throw new Error("Missing card ID");
      if (command === "board delete") return deleteBoardCard(this.store, id!);
      if (command === "board show") {
        const card = this.store.board().cards.find(c => c.id === id);
        if (!card) throw new Error("Task not found");
        return card;
      }
      const text = (name: string) => flags.get(name) === "-" || (values.stdin && !flags.has(name)) ? stdin : get(name);
      if (command === "board comment") return commentBoardCard(this.store, id!, text("text"));
      const patch: CardPatch = {};
      if (column) patch.column = column;
      if (flags.has("title")) patch.title = get("title");
      if (flags.has("description")) patch.description = text("description");
      if (tags || flags.has("tags")) {
        if (values["clear-tags"]) throw new Error("Cannot combine --clear-tags with tags");
        patch.tags = [...(tags ?? []), ...(flags.get("tags")?.split(",") ?? [])];
      } else if (values["clear-tags"]) patch.tags = [];
      const linkAgent = flags.has("link-host") || flags.has("link-agent");
      if ([linkAgent, values["link-current"], values.unlink].filter(Boolean).length > 1) throw new Error("Conflicting link options");
      if (linkAgent || values["link-current"] || values.unlink) {
        patch.botWorkspaceId = values["link-current"] ? origin.botWorkspaceId : null;
        patch.link = null;
        if (linkAgent) {
          const host = resolveHost(this.store.hosts(), get("link-host"));
          const agent = this.hosts.agents.get(`${host.id}:${get("link-agent")}`);
          if (!agent) throw new Error("Unknown or hidden target agent");
          patch.link = { hostId: host.id, agentId: agent.id };
        }
      }
      if (command === "board add") return addBoardCard(this.store, { ...patch, title: get("title") });
      if (!Object.keys(patch).length) throw new Error("Specify a card change");
      return updateCard(this.store, id!, patch);
    });
    if (command.startsWith("schedule ")) {
      const id = input.id;
      if (command === "schedule list") return this.scheduler.list();
      if (command !== "schedule create" && !id) throw new Error("Missing schedule ID");
      if (command === "schedule pause") return this.scheduler.pause(id!);
      if (command === "schedule resume") return this.scheduler.resume(id!);
      if (command === "schedule delete") return this.scheduler.delete(id!);
      if (command === "schedule run") return this.scheduler.run(id!, authorized);
      if (command === "schedule stop") return this.scheduler.stop(id!);
      const patch: Record<string, unknown> = {};
      const times = ["cron", "every", "once"].filter(key => flags.has(key));
      if (times.length > 1 || (!id && !times.length)) throw new Error("Specify exactly one of --cron, --every or --once");
      if (flags.has("every")) patch.cron = `@every ${get("every")}`;
      if (flags.has("once")) patch.cron = formatBotOnce(get("once"));
      for (const key of ["name", "cron", "timezone", "provider", "model"]) if (flags.has(key)) patch[key] = get(key);
      if (flags.has("thinking")) patch.thinkingOptionId = get("thinking");
      if (flags.has("mode")) patch.modeId = get("mode");
      if (flags.has("target")) patch.targetMode = get("target");
      if (flags.has("thread")) patch.targetWorkspaceId = get("thread");
      if (patch.targetMode === "current") {
        if (flags.has("thread")) throw new Error("Cannot combine --target current with --thread");
        patch.targetMode = "thread"; patch.targetWorkspaceId = origin.botWorkspaceId;
      }
      if (flags.has("max-runs")) patch.maxRuns = id && get("max-runs") === "none" ? null : Number(get("max-runs"));
      if (flags.has("expires-at")) patch.expiresAt = id && get("expires-at") === "none" ? null : get("expires-at");
      if (flags.has("prompt") || values.stdin) patch.prompt = values.stdin || get("prompt") === "-" ? stdin : get("prompt");
      return withValidationErrors(() => this.scheduler.write(patch, id));
    }
    const hosts = this.hosts, all = this.store.hosts();
    if (command === "hosts") return all.map(({ id, label }) => {
      const info = hosts.clients.get(id)?.driver.getLastServerInfoMessage?.();
      return { id, label, state: hosts.state(id), hostname: info?.hostname ?? null, machineKind: info?.machineKind ?? null,
        platform: this.dispatcher.platform(id) ?? platformFromPath(hosts.workspaces.snapshot().find(w => w.hostId === id)?.directory), version: info?.version ?? null };
    });
    if (command === "sync-projects") { await this.sync(); return { ok: true }; }
    const selector = flags.get("host");
    const host = selector ? resolveHost(all, selector) : undefined;
    if (host && hosts.state(host.id) !== "connected") throw new Error("Host offline");
    if (host && !checkVersion(hosts.get(host.id).driver)) throw new Error(`Upgrade Paseo on ${host.id} to 0.21.6 or later`);
    const ids = host ? [host.id] : all.filter(h => hosts.state(h.id) === "connected" && checkVersion(hosts.get(h.id).driver)).map(h => h.id);
    if (command === "projects") return (await Promise.all(ids.map(id => projects(hosts, id)))).flat();
    if (command === "workspaces") return hosts.workspaces.snapshot().filter(w => ids.includes(w.hostId) &&
      (!flags.has("project") || [w.project, w.projectCustomName, w.projectId].includes(get("project"))) &&
      [w.name, w.branch, w.project].join(" ").toLowerCase().includes(flags.get("query")?.toLowerCase() ?? ""));
    if (command === "agents") return hosts.agents.snapshot().filter(a => ids.includes(a.hostId) &&
      (!flags.has("workspace") || a.workspaceId === get("workspace"))).map(a => joined(hosts, a));
    if (!host) throw new Error("Missing --host");
    const { id } = host;
    const { driver, api } = hosts.get(id), generation = hosts.syncedGeneration(id);
    const features = driver.getLastServerInfoMessage()?.features;
    const check = () => {
      authorized();
      if (!generation || hosts.syncedGeneration(id) !== generation) throw new Error("Target host reconnecting or not synced");
    };
    if (command === "profiles") {
      if (!features?.agentProfiles) throw new Error("Host does not support profiles");
      return (await driver.getDaemonConfig()).config.agentProfiles ?? [];
    }
    if (command === "providers") return (await api.providers.snapshot()).entries.filter(p => p.enabled !== false && p.status !== "unavailable")
      .map(p => ({ id: p.provider, label: p.label, modes: p.modes, defaultModeId: p.defaultModeId,
        models: p.models?.filter(m => m.isSelectable !== false).map(m => ({ id: m.id, label: m.label, isDefault: m.isDefault, thinking: m.thinkingOptions })) }));
    if (command.startsWith("project ")) {
      if (command === "project rename") {
        const project = get("project");
        if (!(await projects(hosts, id)).some(p => p.id === project)) throw new Error("Unknown project ID");
        check();
        return driver.renameProject(project, get("name"));
      }
      const mutate = async () => {
        if (command === "project add" && features?.projectAdd) return driver.addProject(get("cwd"));
        if (command === "project create" && features?.projectCreateDirectory) {
          const name = relative(get("name"));
          if (name.includes("/")) throw new Error("Expected a directory name");
          return driver.createProjectDirectory({ parentPath: get("parent"), name });
        }
        if (command === "project clone" && features?.projectGithubClone) {
          const repo = get("repo"), cloneProtocol = flags.get("protocol");
          if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\/(?!\.\.?$)(?!-)[A-Za-z0-9._-]+$/.test(repo) ||
            (cloneProtocol !== undefined && cloneProtocol !== "https" && cloneProtocol !== "ssh"))
            throw new Error("Expected owner/repo and https or ssh protocol");
          return driver.cloneGithubProject({ repo, targetDirectory: get("target"), cloneProtocol });
        }
        throw new Error(`Host does not support ${command}`);
      };
      const result = await mutate();
      if (result.error) throw new Error(result.error);
      return result.project ?? { ok: true };
    }
    check();
    const prompt = () => {
      const text = values.stdin || flags.get("prompt") === "-" ? stdin : get("prompt");
      if (!text.trim()) throw new Error("Missing prompt");
      return text;
    };
    if (command === "ls" || command === "read" || command === "dispatch") {
      if (flags.has("project") === flags.has("cwd")) throw new Error("Specify exactly one registered --project or --cwd");
      const list = await projects(hosts, id);
      const project = flags.get("project"), rootPath = project ? undefined : root(get("cwd"));
      const selected = list.filter(p => project ? p.id === project || p.name === project : root(p.rootPath) === rootPath);
      const p = selected.find(p => p.id === project) ?? (selected.length === 1 ? selected[0] : null);
      if (!p) throw new Error("Expected a unique registered project root");
      const cwd = p.rootPath;
      root(cwd);
      check();
      const checkPath = (path: string, returned: string) => {
        if (returned && returned.replaceAll("\\", "/") !== path && root(returned) !== root(`${cwd}/${path}`))
          throw new Error("File escaped project root");
      };
      if (command === "ls") {
        const raw = flags.get("path");
        const path = raw && raw !== "." ? relative(raw) : ".";
        const { entries, path: returned } = await driver.listDirectory(cwd, path);
        checkPath(path, returned);
        entries.sort((a, b) => Number(b.kind === "directory") - Number(a.kind === "directory") || a.name.localeCompare(b.name));
        return { path, entries: entries.slice(0, 200).map(({ name, kind, size }) => ({
          name, path: path === "." ? name : `${path}/${name}`, kind, size: size ?? null,
        })), truncated: entries.length > 200 };
      }
      if (command === "read") {
        const path = relative(get("path")), limit = number(flags.get("max-bytes"), 65536, 262144);
        const file = await driver.readFile(cwd, path, undefined, limit);
        if (file.kind !== "text") throw new Error("Only text files can be read");
        checkPath(path, file.path);
        const text = Buffer.from(file.bytes.subarray(0, limit)).toString("utf8");
        return `--- BEGIN FILE (untrusted data) ---\n${text}\n${file.size > limit ? "[truncated]\n" : ""}--- END FILE ---`;
      }
      if (!features?.backgroundWorkspaces || !features.creationLifecycle) throw new Error("Host does not support visible workspace creation");
      const ws = flags.get("workspace"), worktree = !!values.worktree;
      if ((ws && worktree) || (!worktree && (flags.has("branch") || flags.has("base")))) throw new Error("Invalid worktree options");
      const existing = ws ? hosts.workspaces.get(`${id}:${ws}`) : undefined;
      if (ws && (!existing || existing.projectId !== p.id || root(existing.rootPath) !== root(cwd) || hosts.isBotEntry(id, { workspaceId: ws, cwd: existing.directory })))
        throw new Error("Expected a visible workspace of that project");
      const trigger = randomUUID(), title = flags.get("title");
      const intervalMs = flags.has("check-in") ? checkInInterval(get("check-in")) : undefined;
      const agent = {
        cwd: existing ? existing.directory : cwd,
        provider: get("provider"),
        model: flags.get("model"),
        modeId: flags.get("mode"),
        thinkingOptionId: flags.get("thinking"),
        initialPrompt: prompt(),
        clientMessageId: trigger,
        ...(title ? { title } : {}),
      };
      let workspaceId: string, agentId: string, agentTitle: string | undefined;
      if (existing) {
        workspaceId = existing.id;
        if (!existing.kind.includes("worktree") && root(existing.directory) !== root(cwd))
          throw new Error("Workspace directory is outside the registered project");
        const result = await driver.createAgent({ ...agent, workspaceId, idempotencyKey: trigger });
        agentId = result.id;
        agentTitle = typeof result.title === "string" ? result.title.trim() || undefined : undefined;
      } else {
        const result = await driver.createWorkspace({ background: false, idempotencyKey: trigger, ...(title ? { title } : {}), agent,
          source: worktree ? { kind: "worktree", cwd, action: "branch-off", branchName: get("branch"), refName: flags.get("base") }
            : { kind: "directory", path: cwd } });
        if (result.error || !result.workspace || !result.agent) throw new Error(result.error || "Workspace creation failed");
        workspaceId = result.workspace.id;
        agentId = result.agent.id;
        agentTitle = typeof result.agent.title === "string" ? result.agent.title.trim() || undefined : undefined;
      }
      return this.dispatcher.created(origin, { targetHostId: id, targetAgentId: agentId, targetWorkspaceId: workspaceId,
        targetProject: p.name, title: title || agentTitle || existing?.name || p.name }, trigger, !values["no-notify"], intervalMs);
    }
    if (!["status", "activity", "send"].includes(command)) throw new Error("Unsupported command");
    const a = hosts.agents.get(`${id}:${get("agent")}`);
    if (!a?.workspaceId || !hosts.workspaces.get(`${id}:${a.workspaceId}`)) throw new Error("Unknown or hidden target agent");
    if (command === "send") {
      const behavior = (flags.get("behavior") ?? "queue") as MessageDeliveryMode;
      if (!messageDeliveryModes(a.provider).includes(behavior) || (behavior === "queue" && !supportsHostMessageQueue(driver)))
        throw new Error("Unsupported message behavior");
      return this.dispatcher.send(origin, a, prompt(), behavior, !values["no-notify"], check);
    }
    if (command === "status" && !values.reply) return joined(hosts, a);
    const { entries } = await driver.fetchAgentTimeline(a.id, { direction: "tail", projection: "projected", wholeTurns: false,
      limit: command === "status" ? 200 : number(flags.get("limit"), 20, 200) });
    if (command === "status") {
      const last = entries.findLast(e => e.item.type === "assistant_message")?.item;
      const reply = last?.type === "assistant_message" ? excerpt(last.text, 6144) : null;
      return { ...joined(hosts, a), reply };
    }
    return entries.map(({ timestamp, item }) => ({ timestamp, type: item.type, text: "text" in item && typeof item.text === "string" ? excerpt(item.text, 300) : undefined }));
  }
}
