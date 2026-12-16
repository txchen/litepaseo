/** Pure display helpers for the conversation, modelled on Paseo's own web client. */
import type { InjectionKey, Ref, ShallowRef } from "vue";
import type { ProviderSubagent, RewindMode, TimelineRow } from "../shared/wire.ts";

export interface TimelineContext {
  /** "/api/hosts/<host>/agents/<agent>" for the open conversation. */
  base: string;
  cwd: string;
  /** The open agent's key, for file links that open in a tab (`?session=`). */
  session?: string;
  /** The directory file tabs read from (the workspace checkout, else the agent's cwd). */
  workspace?: string;
  /** The host's daemon is on the server's machine (images Paseo saved can be read). */
  localHost?: boolean;
  /** What the provider can rewind to before a user message (none: no rewind button). */
  rewindModes?: RewindMode[];
  rewinding?: Ref<boolean>;
  rewind?: (messageId: string, text: string, mode: RewindMode) => void;
  /** The open agent's provider subagents, so the tool call that started one links to it. */
  subagents?: ShallowRef<ProviderSubagent[]>;
  openSubagent?: (id: string) => void;
}
export const TIMELINE_CONTEXT: InjectionKey<ShallowRef<TimelineContext>> = Symbol("litepaseo-timeline");

type Item = Record<string, any>;
const str = (value: unknown) => (typeof value === "string" && value.length > 0 ? value : undefined);

/** "/repo/src/a.ts" under cwd "/repo" → "src/a.ts" (Paseo's stripCwdPrefix). */
export function stripCwd(path: string, cwd?: string) {
  if (!cwd || !path) return path;
  const base = cwd.replace(/\\/g, "/").replace(/\/+$/, "");
  const p = path.replace(/\\/g, "/");
  if (p.startsWith(base + "/")) return p.slice(base.length + 1);
  return p === base ? "." : path;
}

const humanize = (name: string) => {
  const n = name.trim();
  if (!n || /[:./]/.test(n) || n.includes("__")) return n || "Tool";
  return n.replace(/[._-]+/g, " ").split(" ").filter(Boolean).join(" ").toLowerCase().replace(/^./, (c) => c.toUpperCase());
};

export interface ToolDisplay {
  icon: string;
  /** The verb ("Run", "Read"): the tooltip, and the label for tools an icon cannot name. */
  name: string;
  summary: string;
  kind: string;
  /** Paseo shows shell/file/search rows as icon + subject only; the icon says what it is. */
  showName: boolean;
  /** Right-aligned detail: "137 lines", "+4 −1". */
  meta: string;
}

const SHELL_ICONS: [RegExp, string][] = [
  [/^(npm|npx|pnpm|pnpx|yarn|bun|bunx)$/, "npm"],
  [/^(node|deno|tsx|ts-node|vitest|jest|tsc|eslint|prettier|vite)$/, "js"],
  [/^(rg|grep|egrep|find|fd|ag|ls|tree|locate)$/, "search"],
  [/^git$/, "branch"],
  [/^(gh|glab)$/, "git-pr"],
  [/^(curl|wget|http)$/, "globe"],
  [/^(cat|head|tail|less|sed|awk|wc|jq)$/, "terminal"],
  [/^(python|pip|pipx|uv|uvx|poetry|ruff)$/, "python"],
  [/^(rustc|cargo|rustup)$/, "rust"],
  [/^(go|gofmt)$/, "go"],
  [/^(docker|docker-compose|podman|kubectl|helm)$/, "docker"],
  [/^(psql|sqlite|sqlite3|mysql|redis-cli|mongosh)$/, "database"],
  [/^(aws|gcloud|az|terraform|pulumi|wrangler)$/, "cloud"],
  [/^(pytest|playwright|cypress|mocha)$/, "flask"],
  [/^(make|cmake|ninja|gradle)$/, "hammer"],
  [/^(ssh|scp|rsync)$/, "network"],
];
const knownShellIcon = (program: string) => SHELL_ICONS.find(([re]) => re.test(program))?.[1];
const SETUP = new Set(["cd", "export", "set"]);
const WRAPPERS: Record<string, readonly string[]> = {
  sudo: ["-u", "--user", "-g", "--group", "-C", "--close-from", "-D", "--chdir", "-R", "--chroot", "-p", "--prompt", "-T", "--command-timeout", "-r", "--role", "-t", "--type"],
  env: ["-u", "--unset", "-C", "--chdir"], timeout: ["-s", "--signal", "-k", "--kill-after"],
  nohup: [], time: ["-f", "--format", "-o", "--output"], command: [], exec: ["-a"],
};
const LAUNCHER_OPTIONS = ["-p", "--package", "-c", "--call", "--with", "--with-editable", "--with-requirements", "--from", "--python"];
const ASSIGNMENT = /^[a-z_]\w*=/i;
const OPERATORS = /^(?:&&|\|\||[;|&\n])$/;
const programName = (word: string) => word.split(/[/\\]/).at(-1)!.toLowerCase().replace(/\.exe$/, "")
  .replace(/^(python|pip|node|ruby|perl|php|gcc|clang|go)\d+(?:\.\d+)*$/, "$1");
const innerProgram = (word: string) => programName(word.replace(/@[^@/]+$/, ""));

function shellSegment(words: string[]): string {
  let i = 0;
  const skipOptions = (values: readonly string[]) => {
    while (words[i]?.startsWith("-")) {
      const opt = words[i++];
      if (opt === "--") break;
      if (values.includes(opt)) i++;
    }
  };
  while (i < words.length) {
    const word = words[i++];
    if (ASSIGNMENT.test(word)) continue;
    const program = programName(word);
    if (SETUP.has(program)) return "";
    if (Object.hasOwn(WRAPPERS, program)) {
      skipOptions(WRAPPERS[program]);
      if (program === "timeout" && /^\d+(?:\.\d+)?[smhd]?$/.test(words[i] ?? "")) i++;
      continue;
    }
    const subcommand = /^(?:pnpm|npm|yarn)$/.test(program) && words[i] === (program === "yarn" ? "dlx" : "exec");
    if (subcommand || /^(?:npx|pnpx|bunx|uvx)$/.test(program)) {
      if (subcommand) i++;
      skipOptions(LAUNCHER_OPTIONS);
      const inner = words[i] ? innerProgram(words[i]) : "";
      if (knownShellIcon(inner)) return inner;
    }
    return program;
  }
  return "";
}

/** Best-effort recognizer, not a shell interpreter. Split only on unquoted operators. */
export function shellProgram(command: string): string {
  const tokens = command.match(/&&|\|\||[;|&\n]|(?:\\[^\n]|'[^']*'|"(?:(?:\\.)|[^"\\])*"|[^\s;|&'"\\])+/g) ?? [];
  let segment: string[] = [];
  for (const token of tokens) {
    if (OPERATORS.test(token)) {
      const program = shellSegment(segment);
      if (program) return program;
      segment = [];
    } else {
      segment.push(token.replace(/^(["'])(.*)\1$/, "$2").replace(/\\([ '"])/g, "$1"));
    }
  }
  return shellSegment(segment);
}
export const shellIcon = (command: string) => knownShellIcon(shellProgram(command)) ?? "terminal";

export interface McpTool { server: string; tool: string }
const FILE_EXTENSION = /^(?:[cm]?[jt]sx?|vue|svelte|py|rb|go|rs|java|kt|sh|bash|ps1|toml|jsonc?|ya?ml|mdx?|txt|log|ini|env|lock|conf|cfg|sql|css|scss|html?|xml|svg|png|jpe?g|webp|gif|bmp|avif|exe)$/i;
/** Known provider spellings; dotted names that look like filenames are left alone. */
export function parseMcpTool(name: string): McpTool | null {
  const explicit = /^mcp__([\w.-]+?)__([\w.-]+)$/i.exec(name) ?? /^([\w.-]+)\s+\/\s+([\w.-]+)$/.exec(name);
  if (explicit) return { server: explicit[1], tool: explicit[2] };
  const dotted = /^([\w-]+)\.([\w-]+)$/.exec(name);
  if (!dotted || FILE_EXTENSION.test(dotted[2]) || /^(?:dockerfile|makefile|readme|license)$/i.test(dotted[1])) return null;
  return { server: dotted[1], tool: dotted[2] };
}
const MCP_ICONS: [RegExp, string][] = [
  [/^(github|gitlab|gitea|bitbucket)$/, "git-pr"], [/^(postgres(?:ql)?|sqlite|mysql|redis|supabase)$/, "database"],
  [/^(aws|cloudflare|gcp|azure)$/, "cloud"], [/^(playwright|puppeteer|browser)$/, "globe"], [/^(filesystem|fs)$/, "folder"],
];
const prettyMcp = (name: string) => humanize(name.replace(/[.-]/g, " "));

/** "/home/me/code/a/b/c/file.ts" → "/home/me/code/…/file.ts" inside a one-line command. */
export function elidePaths(text: string) {
  return text.replace(/(?:~|\/)[^\s'"`]*\/[^\s'"`]*/g, (path) => {
    const parts = path.split("/");
    return parts.length > 5 ? [...parts.slice(0, 4), "…", parts[parts.length - 1] || parts[parts.length - 2] + "/"].join("/") : path;
  });
}

const lineCount = (text: unknown) => {
  const t = typeof text === "string" ? text : "";
  if (!t) return 0;
  return t.split("\n").length - (t.endsWith("\n") ? 1 : 0);
};
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
export function diffStats(diff: string) {
  let add = 0, del = 0;
  for (const line of diff.split("\n")) {
    if (line.startsWith("+") && !line.startsWith("+++ ")) add++;
    else if (line.startsWith("-") && !line.startsWith("--- ")) del++;
  }
  return { add, del };
}
function diffMeta(diff: string) {
  if (!diff) return "";
  const { add, del } = diffStats(diff);
  return add || del ? "+" + add + " −" + del : "";
}

function fileKind(name: string): "read" | "edit" | "write" | null {
  if (/^(read|view|cat)/.test(name)) return "read";
  if (/^(edit|patch|apply|multiedit|str_replace)/.test(name)) return "edit";
  return name.startsWith("write") ? "write" : null;
}
/** Real file arguments, not a display summary or an input description. */
export function fileTool(item: Item) {
  const d = (item.detail ?? {}) as Item;
  if (d.type === "read" || d.type === "write" || d.type === "edit")
    return str(d.filePath) ? { kind: d.type as "read" | "write" | "edit", path: String(d.filePath) } : null;
  if (d.type !== "unknown" && d.type !== undefined) return null;
  const name = String(item.name ?? "");
  if (parseMcpTool(name)) return null;
  const kind = fileKind(name.toLowerCase()), input = d.input;
  const path = str(input?.path) ?? str(input?.file_path) ?? str(input?.filePath);
  return kind && path ? { kind, path } : null;
}
export const toolStatus = (item: Item) => String(item.status ?? "running");
const TOOL_IMAGE = /\.(?:png|jpe?g|webp|gif|bmp|avif|svg)$/i;
export function toolImagePath(item: Item): string | undefined {
  const file = fileTool(item);
  return file?.kind === "read" && TOOL_IMAGE.test(file.path) ? file.path : undefined;
}

/** A tool call as one line, as Paseo shows it: an icon that names the action, then the subject. */
export function toolExitCode(d: Record<string, unknown>) {
  const code = d.exitCode ?? d.exit_code;
  return typeof code === "number" && Number.isFinite(code) && code !== 0 ? code : null;
}

export function providerData(value: unknown): Item {
  if (typeof value === "string") {
    try { value = JSON.parse(value); } catch { return {}; }
  }
  if (!value || typeof value !== "object") return {};
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null ? value as Item : {};
}

export function stepsOf(item: Item) {
  const steps = providerData(item.detail?.input).steps;
  if (!Array.isArray(steps)) return [];
  return steps.flatMap(step => {
    const text = typeof step?.title === "string" && step.title.trim();
    const state = String(step?.status).toLowerCase().replace(/[\s-]/g, "_");
    const status = /^(done|completed?|finished|success|succeeded)$/.test(state) ? "completed"
      : /^(in_?progress|running|active|doing|started)$/.test(state) ? "in_progress"
      : /^(blocked|failed|error|errored)$/.test(state) ? "blocked" : "pending";
    return text ? [{ text, status, completed: status === "completed" }] : [];
  });
}

export function toolDisplay(item: Item, cwd?: string): ToolDisplay {
  const d = (item.detail ?? {}) as Item;
  const input = ((d.type === "unknown" || !d.type) && d.input && typeof d.input === "object" ? d.input : {}) as Item;
  const path = (p: unknown) => stripCwd(String(p ?? ""), cwd);
  const name = String(item.name ?? "");
  const exit = toolExitCode(d);
  const make = (kind: string, icon: string, verb: string, summary: string, showName = false, meta = ""): ToolDisplay =>
    ({ kind, icon, name: verb, summary, showName, meta: exit === null ? meta : [meta, `exit ${exit}`].filter(Boolean).join(" · ") });
  const shell = (command: string) => make("shell", shellIcon(command), "Run", elidePaths(command.split("\n")[0]));
  const read = (file: unknown) => make("read", toolImagePath(item) ? "image" : "eye", "Read", path(file));
  if (/^(askuserquestion|request_user_input(_async)?|ask(_user)?(_question)?|question)$/i.test(name)) {
    const first = item.metadata?.questions?.[0] ?? providerData(d.input).questions?.[0];
    return make("question", "chat", "Questions", str(first?.question ?? first?.title ?? first?.prompt) ?? "", true);
  }
  if (name === "update_steps") {
    const steps = stepsOf(item);
    if (steps.length) return make("steps", "list", "Steps", steps.filter(s => s.completed).length + "/" + steps.length, true);
  }
  if (name === "manage_task") {
    const data = providerData(d.input);
    const action = (str(data.Action) ?? str(data.action) ?? "").toLowerCase();
    return make("task", "terminal", action === "status" ? "Task status" : /^(stop|kill)$/.test(action) ? "Stop task" : action === "list" ? "List tasks" : action ? "Task " + action : "Task",
      (str(data.TaskId) ?? str(data.taskId) ?? str(data.task_id) ?? "").split("/").filter(Boolean).pop() ?? "", true);
  }
  if (name === "call_mcp_tool") {
    const data = providerData(d.input);
    const tool = str(data.ToolName) ?? str(data.tool_name) ?? str(data.toolName) ?? str(data.tool) ?? /^MCP Tool (.+)$/.exec(str(d.command) ?? "")?.[1];
    if (typeof tool === "string") {
      const parsed = parseMcpTool(tool);
      const server = str(data.ServerName) ?? str(data.McpServerName) ?? str(data.server_name) ?? str(data.serverName) ?? str(data.server) ?? parsed?.server ?? "MCP";
      return make("mcp", "plug", "MCP", server + " / " + (parsed?.tool ?? tool));
    }
  }
  const mcp = d.type === "unknown" || d.type === "plain_text" || !d.type ? parseMcpTool(name) : null;
  if (mcp) {
    const icon = MCP_ICONS.find(([pattern]) => pattern.test(mcp.server.toLowerCase()))?.[1] ?? "plug";
    return make("mcp", icon, prettyMcp(mcp.server), prettyMcp(mcp.tool), true);
  }
  switch (d.type) {
    case "shell":
      return shell(String(d.command ?? ""));
    case "read":
      return read(d.filePath);
    case "edit":
      return make("edit", "edit", "Edit", path(d.filePath), false, diffMeta(editDiff(item)));
    case "write":
      return make("write", "edit", "Write", path(d.filePath), false, d.content ? plural(lineCount(d.content), "line") : "");
    case "search":
      return make("search", d.toolName === "web_search" ? "globe" : "search", d.toolName === "web_search" ? "Search web" : "Search", String(d.query ?? ""));
    case "fetch":
      return make("fetch", "globe", "Fetch", String(d.url ?? ""), true);
    case "sub_agent":
      return make("sub_agent", "bot", str(d.subAgentType) ?? "Task", str(d.description) ?? "", true);
    case "worktree_setup":
      return make("worktree", "branch", "Worktree setup", String(d.branchName ?? ""), true);
    case "plain_text":
      return make("plain", "tool", humanize(name), str(d.label) ?? "", true);
    case "plan":
      return make("plan", "list", "Plan", "", true);
  }
  // Providers that report raw input/output: infer the action from the tool name.
  const lower = name.toLowerCase();
  const file = str(input.path) ?? str(input.file_path) ?? str(input.filePath);
  const subject = str(input.command) ?? str(input.cmd) ?? file ?? str(input.pattern) ?? str(input.query) ?? str(input.url) ?? str(input.description) ?? "";
  if (/^(bash|shell|exec|run|terminal)/.test(lower)) return shell(subject);
  const kind = fileKind(lower);
  if (kind === "read") return read(file ?? subject);
  if (kind === "edit") return make("edit", "edit", "Edit", path(file ?? subject), false, diffMeta(editDiff(item)));
  if (kind === "write") return make("write", "edit", "Write", path(file ?? subject), false, input.content ? plural(lineCount(input.content), "line") : "");
  if (/(grep|glob|find|search|ls)$/.test(lower)) return make("search", "search", "Search", subject);
  if (/fetch|browse|http/.test(lower)) return make("fetch", "globe", "Fetch", subject, true);
  if (lower === "thinking") return make("plain", "bulb", "Thinking", "", true);
  if (lower === "task" || lower === "subagent" || lower === "subagents") return make("sub_agent", "bot", "Task", subject, true);
  return make("unknown", "tool", humanize(name), subject, true);
}

/** The first line of a reasoning block, without Markdown emphasis: Paseo's thinking header. */
export function reasoningHeadline(text: string) {
  const line = text.split("\n").map((l) => l.trim()).find(Boolean) ?? "";
  return line.replace(/^#+\s*/, "").replace(/\*\*|__|`/g, "").slice(0, 300);
}

/** Text output of a tool, when the provider reported any. */
export function toolOutput(item: Item): string {
  const d = (item.detail ?? {}) as Item;
  if (d.type === "shell") return String(d.output ?? "");
  if (d.type === "read" || d.type === "write") return String(d.content ?? "");
  if (d.type === "search") return String(d.content ?? (d.filePaths ?? []).join("\n"));
  if (d.type === "fetch") return String(d.result ?? "");
  if (d.type === "sub_agent") return String(d.log ?? "");
  if (d.type === "plain_text" || d.type === "plan") return String(d.text ?? "");
  if (d.type === "worktree_setup") return String(d.log ?? "");
  if (d.type === "unknown") {
    const out = d.output as Item | string | undefined;
    if (typeof out === "string") return out;
    const parts = Array.isArray(out?.content) ? (out!.content as Item[]).filter((c) => c.type === "text").map((c) => String(c.text)) : [];
    if (parts.length) return parts.join("\n");
    return out === undefined || out === null ? "" : JSON.stringify(out, null, 2);
  }
  return "";
}

/** A unified diff for an edit: the provider's own, or one built from old/new strings. */
export function editDiff(item: Item): string {
  const d = (item.detail ?? {}) as Item;
  const lines = (text: unknown, mark: string) =>
    String(text ?? "").split("\n").filter((_, i, a) => i < a.length - 1 || a[i] !== "").map((l) => mark + l);
  const pair = (oldText: unknown, newText: unknown) => [...lines(oldText, "-"), ...lines(newText, "+")];
  if (d.type === "edit") {
    if (str(d.unifiedDiff)) return d.unifiedDiff;
    if (d.oldString === undefined && d.newString === undefined) return "";
    return pair(d.oldString, d.newString).join("\n");
  }
  // Raw provider input: { oldText, newText } or { edits: [{ oldText, newText }] }.
  const input = d.type === "unknown" && d.input && typeof d.input === "object" ? (d.input as Item) : null;
  if (!input) return "";
  const edits: Item[] = Array.isArray(input.edits) ? input.edits : [input];
  const out: string[] = [];
  for (const e of edits) {
    const oldText = e.oldText ?? e.old_string ?? e.oldString, newText = e.newText ?? e.new_string ?? e.newString;
    if (oldText === undefined && newText === undefined) continue;
    if (out.length) out.push("@@");
    out.push(...pair(oldText, newText));
  }
  return out.join("\n");
}

/** "42s", "11m 40s", "1h 5m" — Paseo's formatDuration. */
export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "0s";
  const s = ms / 1000;
  if (s < 60) return `${Math.floor(s)}s`;
  const m = Math.floor(s / 60);
  if (m < 60) {
    const rest = Math.floor(s) % 60;
    return rest ? `${m}m ${rest}s` : `${m}m`;
  }
  const h = Math.floor(m / 60),
    rest = m % 60;
  return rest ? `${h}h ${rest}m` : `${h}h`;
}

const timeOfDay = (d: Date) => d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
const dayIndex = (d: Date) => Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86_400_000);
/** Full local date and time for tooltips: "12 Nov 2026, 23:23". */
export function formatFullTimestamp(at: Date): string {
  return `${at.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}, ${timeOfDay(at)}`;
}
/** Today: "23:23"; tomorrow: "Tomorrow 23:23"; this week: "Tue, 10 Nov, 23:23"; older: "12 Nov 2026, 23:23". */
export function formatMessageTimestamp(at: Date, now = new Date()): string {
  const t = timeOfDay(at);
  const days = dayIndex(now) - dayIndex(at);
  if (days === 0) return t;
  if (days === -1) return `Tomorrow ${t}`;
  if (days < 7 && days > -7 && at.getFullYear() === now.getFullYear()) {
    return `${at.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" })}, ${t}`;
  }
  return formatFullTimestamp(at);
}
/** Day divider label in chat history: "Today · 12 Nov", "Yesterday · 11 Nov", "Tue, 10 Nov", or "Mon, 10 Nov 2025". */
export function formatDayDivider(at: Date, now = new Date()): string {
  const days = dayIndex(now) - dayIndex(at);
  const sameYear = at.getFullYear() === now.getFullYear();
  const dateOnly = at.toLocaleDateString(undefined, sameYear
    ? { day: "numeric", month: "short" }
    : { day: "numeric", month: "short", year: "numeric" });
  if (days === 0) return `Today · ${dateOnly}`;
  if (days === 1) return `Yesterday · ${dateOnly}`;
  return at.toLocaleDateString(undefined, sameYear
    ? { weekday: "short", day: "numeric", month: "short" }
    : { weekday: "short", day: "numeric", month: "short", year: "numeric" });
}
/** Map of row seqStart -> day divider label for the first row of each local calendar day. */
export function dayDividers(rows: readonly TimelineRow[], now = new Date()): Map<number, string> {
  const out = new Map<number, string>();
  let lastDay: number | null = null;
  for (const row of rows) {
    const ms = Date.parse(row.timestamp);
    if (!Number.isFinite(ms)) continue;
    const at = new Date(ms);
    const day = dayIndex(at);
    if (day !== lastDay) {
      out.set(row.seqStart, formatDayDivider(at, now));
      lastDay = day;
    }
  }
  return out;
}

/** Sidebar age: "now", "5m", "3h", "2d", "4w", "Mar 3". */
export function relativeAge(at: number, now = Date.now()): string {
  if (!at) return "";
  const s = Math.max(0, (now - at) / 1000);
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)}d`;
  if (s < 86400 * 35) return `${Math.floor(s / 86400 / 7)}w`;
  return new Date(at).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export interface TurnFooter {
  model?: string;
  /** Completion time label. */
  at: string;
  /** Full local date and time for tooltips. */
  fullAt: string;
  /** "11m 40s", or "" when the turn's start is outside the loaded rows. */
  took: string;
  /** seqStarts of the turn's assistant messages, for "Copy turn". */
  messages: number[];
  metrics?: import("../shared/wire.ts").AgentMetric[];
}

/**
 * Footers for finished turns, keyed by the seqStart of each turn's last row. A turn is the run of
 * rows sharing a turnId; it is finished once a later turn exists or the agent is idle. Its
 * duration runs from its user message to its last row. O(rows), once per membership/row change.
 */
export function turnFooters(
  rows: TimelineRow[],
  lastFinished: boolean,
  now = new Date(),
  displayed?: ReadonlySet<number>,
): Map<number, TurnFooter> {
  const out = new Map<number, TurnFooter>();
  let current: {
    id: string;
    first: TimelineRow;
    last: TimelineRow;
    lastDisplayed: TimelineRow | null;
    messages: number[];
    metrics?: import("../shared/wire.ts").AgentMetric[];
  } | null = null;
  const close = (finished: boolean) => {
    if (!current || !finished) return;
    const end = Date.parse(current.last.timestamp);
    if (!Number.isFinite(end)) return;
    const start = current.first.item.type === "user_message" ? Date.parse(current.first.timestamp) : NaN;
    const anchor = (displayed ? current.lastDisplayed : current.last) ?? current.last;
    const endDate = new Date(end);
    out.set(anchor.seqStart, {
      at: formatMessageTimestamp(endDate, now),
      fullAt: formatFullTimestamp(endDate),
      took: Number.isFinite(start) && end >= start ? formatDuration(end - start) : "",
      messages: current.messages,
      ...(current.metrics?.length ? { metrics: current.metrics } : {}),
    });
  };
  for (const row of rows) {
    if (!row.turnId) continue; // plugin rows and other out-of-turn entries
    if (current && current.id !== row.turnId) {
      close(true);
      current = null;
    }
    current ??= { id: row.turnId, first: row, last: row, lastDisplayed: null, messages: [] };
    current.last = row;
    if (!displayed || displayed.has(row.seqStart)) current.lastDisplayed = row;
    if (row.turnMetrics?.length) current.metrics = row.turnMetrics;
    if (row.item.type === "assistant_message") current.messages.push(row.seqStart);
  }
  close(lastFinished);
  return out;
}

/** Image sources an agent can reference: file:// URLs, absolute paths and workspace paths. */
const IMAGE = /!\[([^\]\n]*)\]\(\s*<?([^)\s>]+)>?(\s+"[^"]*")?\s*\)/g;
const IMAGE_EXT = /\.(png|jpe?g|webp|gif|bmp|avif)$/i;
/**
 * Rewrites local image references in Markdown to this server's image endpoint, which reads
 * them through the host. Remote (http/https/data) sources are left untouched; the CSP still
 * decides whether they load.
 */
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

/** Where a local file link in a message leads: a workspace file to open, or a path to copy. */
/** A file tab's reading state, kept while the tab is switched away from. */
export interface FileViewState {
  rendered: boolean;
  scrollTop: number;
  mark: { top: number; height: number } | null;
  /** The `seq` of the last line jump carried out. */
  jumped: number;
}
/** A line, or an inclusive range of lines, in a file (1-based). */
export interface LineRange { line: number; end?: number }
/**
 * Where a local link in a message leads: a workspace file to open in a tab, a workspace
 * directory to show in the Files panel, or a path this app cannot open, to copy.
 */
export type FileLink =
  | ({ kind: "open"; session: string; path: string } & Partial<LineRange>)
  | { kind: "reveal"; session: string; path: string }
  | { kind: "copy"; path: string };
export interface FileLinkContext {
  /** The conversation's agent key (the `?session=` deep link). */
  session: string;
  /** The agent's cwd: relative links resolve against it. */
  cwd: string;
  /** The directory the file viewer reads from; only files under it can open. */
  workspace: string;
  /** False when the daemon runs elsewhere: images Paseo saved on that machine cannot load here. */
  localHost?: boolean;
}
const COPY_PREFIX = "#litepaseo-copy-path=";
const COPY_TITLE = "Can't be opened here: click to copy the path";
/** Link text may hold balanced brackets and images: `[see [1]](a.md)`, `[![logo](l.png)](a.md)`. */
const LINK = /(?<![!\\])\[((?:[^[\]\n]|\[[^[\]\n]*\](?:\([^()\s]*(?:\s+"[^"\n]*")?\))?)*)\]\(\s*(<[^>\n]+>|[^)\s]+)(\s+"[^"\n]*")?\s*\)/g;
/** Characters that would end or confuse a Markdown link destination. */
const mdHref = (href: string) => href.replace(/[()<>\s]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0"));
const mdTitle = (title: string) => `"${title.replace(/"/g, "'")}"`;

/** `C:\repo` or `C:/repo` (a Windows host's absolute path). */
const DRIVE = /^[A-Za-z]:[\\/]/;
const isAbsolutePath = (path: string) => path.startsWith("/") || DRIVE.test(path);
/** Collapses `.`, `..` and repeated slashes; Windows paths use `/` and an upper-case drive. */
function normalize(path: string) {
  let p = /^\/[A-Za-z]:[\\/]/.test(path) ? path.slice(1) : path; // file:///C:/…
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
/** Literal tool file arguments (unlike Markdown links, ? and # can be in the name). */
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
/** The home directory a workspace path sits in (`/home/me`, `/Users/me`, `C:/Users/me`), if any. */
function homeOf(workspace: string) {
  return workspace ? /^(\/home\/[^/]+|\/Users\/[^/]+|\/root|[A-Z]:\/Users\/[^/]+)(?=\/|$)/.exec(normalize(workspace))?.[1] ?? null : null;
}
/** `path` relative to directory `dir` ("" for `dir` itself), or null when it is not inside. */
function within(path: string, dir: string) {
  if (!dir) return null;
  const base = normalize(dir);
  const p = path.replace(/\/$/, "") || "/";
  if (p === base) return "";
  const root = base.endsWith("/") ? base : base + "/";
  return p.startsWith(root) ? p.slice(root.length) : null;
}

/**
 * The absolute file path a Markdown link destination names, or null when it is not a local
 * file (web/mail URLs, in-page anchors, this app's own endpoints). `:12`, `:12:3` and `#L12`
 * suffixes are dropped; relative paths resolve against `cwd`. Directories keep a trailing `/`.
 */
export function localLinkPath(href: string, cwd: string): string | null {
  return localLinkTarget(href, cwd)?.path ?? null;
}

const lineRange = (line: string | undefined, end: string | undefined): LineRange | undefined => {
  const start = Number(line);
  if (!Number.isInteger(start) || start < 1) return undefined;
  const last = Number(end);
  return Number.isInteger(last) && last > start ? { line: start, end: last } : { line: start };
};
/** "12" or "12-20" (the `line=` deep-link parameter). */
export function parseLineRange(text: string | null | undefined): LineRange | undefined {
  const m = /^(\d+)(?:-(\d+))?$/.exec(text ?? "");
  return m ? lineRange(m[1], m[2]) : undefined;
}
const formatLineRange = (range: LineRange) => (range.end ? `${range.line}-${range.end}` : String(range.line));

// Restrict implicit references to standalone source filenames with unambiguous extensions.
const SOURCE_NAME = /^[a-z_][\w-]*\.(?:vue|tsx?|jsx?|svelte)(?::\d+(?:-\d+)?)?$/i;

/**
 * localLinkPath plus the line it points at: `:12`, `:12:3` (line:column), `:12-20`, `#L12`,
 * `#L12C3`, `#L12-L20`. `~/…` resolves against `home` when it is known.
 */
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
    /* keep it as written */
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

/** Applies `fn` outside fenced code blocks and inline code spans, where links are literal. */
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
/** The Markdown link for a local target: open (file), reveal (directory) or copy (anything else). */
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

/** Structured citations carry a literal file path and a separate optional line range. */
export function fileReferenceHref(path: string, range?: LineRange, context?: FileLinkContext): string {
  const full = normalizeToolPath(path, context?.cwd || context?.workspace || "") ?? path;
  return fileLinkDestination({ path: /[\\/]$/.test(path) && !full.endsWith("/") ? full + "/" : full, ...range }, context).href;
}
const resolveIn = (context: FileLinkContext) => ({ cwd: context.cwd || context.workspace, home: homeOf(context.workspace || context.cwd) });

/**
 * Rewrites local links in an agent message so none lead to a page that does not exist:
 * workspace files become `/?session=…&file=…` (opened in a file tab; the URL also works in a
 * new tab), workspace directories `…&dir=…` (shown in the Files panel), and anything the daemon
 * would refuse becomes a click-to-copy path. Web links are kept.
 */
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
  // GitLab uses /-/issues/<n>; GitHub/Gitea/Forgejo/Codeberg use /issues/<n>.
  try {
    if (/gitlab/i.test(new URL(clean).hostname)) return `${clean}/-/issues/${number}`;
  } catch {
    /* ignore malformed URL */
  }
  return `${clean}/issues/${number}`;
}

/**
 * Turns `owner/repo#123` (and `#123` when `repoUrl` is known) in prose into clickable links,
 * skipping code blocks, inline code, existing Markdown links, and URLs.
 */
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
    // Split around existing Markdown links and raw URLs so we never nest links.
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

/** Images Paseo materialized from provider output (`/tmp/paseo-attachments-…/<sha256>.png`). */
const MATERIALIZED = /\/paseo-attachments-[A-Za-z0-9_-]{1,32}\/[a-f0-9]{64}\.[a-z0-9]+$/i;

/**
 * One rule for local images everywhere: a raster image the host can serve shows (`raster`
 * returns its URL); another workspace file (SVG, say) becomes a link that opens it in a tab;
 * anything else becomes a click-to-copy path. No image points at a missing page. Remote, data
 * and this app's own sources, and images in code, stay as written. Run before rewriteFileLinks.
 */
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

/**
 * Images in an agent message (`base` is "/api/hosts/<host>/agents/<agent>"). Workspace images
 * outside the agent's cwd load through the host's file endpoint; any other image on the host's
 * machine (the agent's cwd, another repo, Paseo's saved attachments) through the agent image
 * endpoint, which reads it through the daemon.
 */
export function rewriteMessageImages(markdown: string, base: string, context: FileLinkContext): string {
  const fs = base.replace(/\/agents\/[^/]+$/, "/fs");
  const workspace = context.workspace;
  return rewriteLocalImages(markdown, context, (path, relative) => {
    if (relative !== null && !within(path, context.cwd) && !MATERIALIZED.test(path))
      return `${fs}/raw?cwd=${encodeURIComponent(workspace)}&path=${encodeURIComponent(relative)}`;
    return isAbsolutePath(path) ? `${base}/image?path=${encodeURIComponent(path)}` : null;
  });
}

/**
 * Images in a Markdown file shown in a file tab: relative sources resolve against the file's
 * directory (`context.cwd`); workspace images load through the host's file endpoint.
 */
export function rewriteFileImages(markdown: string, context: FileLinkContext & { rawBase: string }): string {
  const workspace = context.workspace;
  return rewriteLocalImages(markdown, context, (_path, relative) =>
    relative !== null ? `${context.rawBase}/raw?cwd=${encodeURIComponent(workspace)}&path=${encodeURIComponent(relative)}` : null);
}

/** What a clicked link rendered by `rewriteFileLinks` asks for, or null for any other link. */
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

/** First observation wins. Daemon metrics can arrive after the last reply. */
export function turnModels(limit = 512) {
  const history = new Map<string, { model: string; thinking: string; label: string }>();
  return (key: string, agent: { model?: string | null; thinking?: string | null }, label: string, metrics?: TurnFooter["metrics"]) => {
    let saved = history.get(key);
    if (!saved) {
      if (history.size >= limit) history.delete(history.keys().next().value!);
      saved = { model: agent.model || "", thinking: agent.thinking || "", label };
      history.set(key, saved);
    }
    if (saved.model === agent.model && !saved.label) saved.label = label;
    const model = metrics?.find(m => /^model$/i.test(m.label))?.value;
    const thinking = metrics?.find(m => /^(thinking|reasoning)( level| effort)?$/i.test(m.label))?.value;
    const matches = !model || model === saved.model || model === saved.label;
    return [model || saved.label || saved.model.split("/").pop(), thinking || (matches && saved.thinking)].filter(Boolean).join(" · ");
  };
}
