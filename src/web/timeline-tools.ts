type Item = Record<string, any>;
const str = (value: unknown) => (typeof value === "string" && value.length > 0 ? value : undefined);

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
  name: string;
  summary: string;
  kind: string;
  showName: boolean;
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
  env: ["-u", "--unset", "-C", "--chdir"],
  timeout: ["-s", "--signal", "-k", "--kill-after"],
  nohup: [],
  time: ["-f", "--format", "-o", "--output"],
  command: [],
  exec: ["-a"],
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

/** Best-effort recognizer: splits only on unquoted shell operators. */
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

/** Known provider spellings; dotted names that look like filenames are ignored. */
export function parseMcpTool(name: string): McpTool | null {
  const explicit = /^mcp__([\w.-]+?)__([\w.-]+)$/i.exec(name) ?? /^([\w.-]+)\s+\/\s+([\w.-]+)$/.exec(name);
  if (explicit) return { server: explicit[1], tool: explicit[2] };
  const dotted = /^([\w-]+)\.([\w-]+)$/.exec(name);
  if (!dotted || FILE_EXTENSION.test(dotted[2]) || /^(?:dockerfile|makefile|readme|license)$/i.test(dotted[1])) return null;
  return { server: dotted[1], tool: dotted[2] };
}
const MCP_ICONS: [RegExp, string][] = [
  [/^(github|gitlab|gitea|bitbucket)$/, "git-pr"],
  [/^(postgres(?:ql)?|sqlite|mysql|redis|supabase)$/, "database"],
  [/^(aws|cloudflare|gcp|azure)$/, "cloud"],
  [/^(playwright|puppeteer|browser)$/, "globe"],
  [/^(filesystem|fs)$/, "folder"],
];
const prettyMcp = (name: string) => humanize(name.replace(/[.-]/g, " "));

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

export function reasoningHeadline(text: string) {
  const line = text.split("\n").map((l) => l.trim()).find(Boolean) ?? "";
  return line.replace(/^#+\s*/, "").replace(/\*\*|__|`/g, "").slice(0, 300);
}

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
