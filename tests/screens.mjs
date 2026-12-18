// Renders the UI against realistic mocked streams and saves screenshots for visual review.
// Usage: node tests/screens.mjs [outDir]   (requires `npm run build` first)
import { chromium } from "@playwright/test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { findFreePort, isolatedCliEnv } from "./test-env.ts";

/** SCREENS=mobile (or readme) renders only shots whose names contain that string. */
const only = process.env.SCREENS;
const out = resolve(process.argv[2] ?? join(tmpdir(), "litepaseo-screens"));
mkdirSync(out, { recursive: true });
const directory = mkdtempSync(join(tmpdir(), "lp-screens-"));
const port = await findFreePort();
const env = isolatedCliEnv(directory, { port });
const run = (c) =>
  execFileSync(process.execPath, [resolve("dist/server/cli.mjs"), c], { env, encoding: "utf8", timeout: 15000 });

const hosts = [
  { id: "mac", label: "MacBook Pro", state: "connected", customIcons: true },
  { id: "build", label: "build-01", state: "connected" },
  { id: "gpu", label: "gpu-box", state: "disconnected" },
];
const projects = ["litepaseo", "paseo-plugins", "infra", "website", "data-pipeline", "mobile-app", "dotfiles"];
const titles = [
  "Make the BFF directory sync incremental",
  "Fix flaky websocket reconnect test",
  "Add dark mode to settings",
  "Investigate memory growth in worker",
  "Upgrade to Node 24",
  "Write release notes for 0.16",
  "Cloudflare tunnel health checks",
  "Refactor timeline projection",
  "Port schedule runner to cron v2",
  "Audit npm dependencies",
];
const agents = Array.from({ length: 64 }, (_, i) => {
  const host = hosts[i % 3].id;
  const pending =
    i === 1 ? [{ id: "p-1", name: "Bash", title: "Run npm test", kind: "tool", input: { command: "npm test -- --watch=false" } }] : [];
  return {
    key: `${host}:a${i}`,
    hostId: host,
    id: "a" + i,
    workspaceId: "w" + (i === 4 ? 1 : i),
    title: titles[i % titles.length] + (i >= titles.length ? ` (${Math.floor(i / titles.length) + 1})` : ""),
    status: i === 0 || i === 4 ? "running" : i === 7 ? "error" : "idle",
    provider: i % 2 ? "codex" : "pi",
    cwd: `/home/me/code/${projects[i % projects.length]}`,
    project: projects[i % projects.length],
    projectKey: projects[i % projects.length],
    activityAt: 1_000_000 - i,
    turnStartedAt: i === 0 || i === 4 ? Date.now() - 472_000 : null,
    model: i % 2 ? "gpt-6-astra" : "anthropic/claude-opus-5-5",
    thinking: "medium",
    modeId: i % 2 ? "full" : null,
    contextUsed: 670_000 - i * 9_000,
    contextMax: 1_000_000,
    attention: pending.length > 0,
    state: pending.length ? "needs_input" : i === 0 || i === 4 ? "running" : i === 7 ? "failed" : i % 5 === 2 ? "unread" : "done",
    unread: !pending.length && (i === 7 || i % 5 === 2),
    lastError: i === 7 ? "codex exited with code 1: rate limit reached for gpt-5-codex" : null,
    pendingPermissions: pending,
  };
});
// One thread per agent, except a1 and a4 (same host) which share thread w1; a few are pinned and renamed.
const workspaces = agents
  .filter((a) => a.workspaceId === "w" + a.id.slice(1))
  .map((a, n) => ({
    key: `${a.hostId}:${a.workspaceId}`,
    hostId: a.hostId,
    id: a.workspaceId,
    name: a.id === "a5" ? "Release notes (renamed)" : a.title,
    title: a.id === "a5" ? "Release notes (renamed)" : null,
    project: a.project,
    projectKey: a.projectKey,
    projectId: `prj-${a.hostId}-${a.project}`,
    rootPath: a.cwd,
    directory: a.cwd,
    kind: "worktree",
    branch: ["main", "feat/sync", "fix/flaky-ws", null][n % 4],
    pinnedAt: a.id === "a8" || a.id === "a14" ? 1_000 + n : 0,
    activityAt: a.activityAt,
    state: a.state,
    attention: a.attention,
    unread: a.unread,
  }));
let seq = 0;
const started = Date.now() - 3 * 3600_000;
const row = (item, turnId = item.type === "plugin" ? undefined : "t1") => ({
  seqStart: ++seq, seqEnd: seq, timestamp: new Date(started + seq * 41_000).toISOString(), provider: "codex",
  ...(turnId ? { turnId } : {}), item,
});
const rows = [
  row({ type: "user_message", text: "The sidebar re-renders on every agent update. Make the directory sync incremental and keep rendering proportional to what changed." }),
  row({ type: "reasoning", text: "Need to look at how the daemon exposes directory sync…" }),
  row({ type: "tool_call", callId: "c1", name: "shell", status: "completed", error: null, detail: { type: "shell", command: "rg -n \"fetch_agents_request\" packages/server/src" } }),
  row({ type: "tool_call", callId: "c2", name: "read", status: "completed", error: null, detail: { type: "read", filePath: "packages/server/src/server/session.ts" } }),
  row({
    type: "assistant_message",
    text: "The daemon already supports **directory sync**: a `fetch_agents_request` with `sync: { generation, afterSeq }` returns only what changed.\n\n### Plan\n\n1. Keep one `observeAgents` subscription per host\n2. Store summaries in a versioned collection\n3. Stream `changesSince(cursor)` to each browser\n\n```ts\nconst changes = agents.changesSince(stream.last);\nif (changes === null) sendSnapshot();\nelse send({ type: \"changes\", changes });\n```\n\n| Path | Before | After |\n| --- | --- | --- |\n| Idle | every 2s | none |\n| Update | O(n) | O(changes) |",
  }),
  row({ type: "todo", items: [
    { text: "Directory subscription with sync cursor", completed: true },
    { text: "Versioned collection with tombstones", completed: true },
    { text: "Timeline reducer + coalesced ops", completed: false, status: "in_progress" },
    { text: "Virtualized sidebar", completed: false },
  ] }),
  row({ type: "tool_call", callId: "c3", name: "edit", status: "completed", error: null, detail: { type: "edit", filePath: "src/server/host-directory.ts", unifiedDiff: "@@ -12,3 +12,4 @@\n const memo = new Map();\n-let seq = 0;\n+let seq = -1;\n+const tombstones = [];" } }),
  row({ type: "tool_call", callId: "c4", name: "shell", status: "failed", error: "exit code 1", detail: { type: "shell", command: "npm test", exitCode: 1, output: "not ok 3 - paging returns older rows\n  expected 100, got 60" } }),
  row({ type: "assistant_message", text: "One test failed because the fixture used the old paging API. Fixing it now and re-running the suite." }),
  row({ type: "tool_call", callId: "c5", name: "shell", status: "completed", error: null, detail: { type: "shell", command: "npm test" } }),
  row({ type: "assistant_message", text: "All 32 tests pass now. Here is the sidebar after the change:\n\n![Image](file:///tmp/paseo-attachments-AbC123/" + "a".repeat(64) + ".png)" }),
  row({ type: "plugin", pluginId: "turn-speed", id: "t1", kind: "turn-speed", version: 1, data: { provider: "codex", outputTokens: 18432, generationMs: 211000, requests: 14, tokensPerSecond: 87.4 } }),
  row({ type: "plugin", pluginId: "next-input", id: "s1", kind: "next-input", version: 1, data: { agentId: "a1", workspaceId: "w", token: "tok", status: "idle", text: "" } }),
];
const sse = (...events) => ({
  status: 200,
  headers: { "content-type": "text/event-stream" },
  body: events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(""),
});

let browser;
try {
  run("start");
  browser = await chromium.launch({ headless: true });
  const shoot = async (name, { palette, timelineRows = rows, ...options }, steps) => {
    if (only && !name.includes(only)) return;
    const context = await browser.newContext(options);
    const page = await context.newPage();
    if (palette) await page.addInitScript((id) => localStorage.setItem("litepaseo-palette", id), palette);
    await page.route("**/api/stream**", (route) =>
      route.fulfill(
        sse(
          { type: "hosts", hosts },
          ...(name.includes("board-plan") ? [{ type: "board", board: { revision: 1, cards: [
            { id: "idea", column: "Backlog", title: "Explore offline previews", tags: ["mobile", "idea"] },
            { id: "notes", column: "Todo", title: "Write release notes", tags: ["docs"], description: "Call out the new sidebar and include a screenshot." },
            { id: "test", column: "Doing", title: "Check release builds", tags: ["release", "QA"], botWorkspaceId: "bw-release", comments: [{ id: "1", text: "Linux passed", at: Date.now() }] },
            { id: "fix", column: "Done", title: "Fix flaky reconnect test", tags: ["QA"], hostId: "build", agentId: "a1" },
          ] } }] : []),
          { type: "bot-summary", enabled: true, counts: { needs_input: 0, running: 2, review: 1 }, alerts: [], dispatchedNeedsInput: 0 },
          { type: "workspaces-snapshot", generation: "wg", seq: 1, workspaces },
          { type: "snapshot", generation: "g", seq: 1, agents },
        ),
      ),
    );
    await page.route("**/api/bot/labels**", (route) =>
      route.fulfill({
        json: {
          labels: [
            { name: "release", color: "indigo" },
            { name: "perf", color: "amber" },
            { name: "ops", color: "emerald" },
          ],
        },
      }),
    );
    await page.route("**/api/bot/stream**", (route) => {
      const now = Date.now();
      const botThreads = [
        { workspaceId: "bw-daily", hostId: "mac", title: "Daily control", pinned: true, labels: ["ops"], createdAt: now - 7 * 86400e3, updatedAt: now - 3600e3, archivedAt: null, deletedAt: null },
        { workspaceId: "bw-release", hostId: "mac", title: "Cross-platform release", pinned: false, labels: ["release"], createdAt: now - 2 * 86400e3, updatedAt: now - 60e3, archivedAt: null, deletedAt: null },
        { workspaceId: "bw-latency", hostId: "mac", title: "API latency investigation", pinned: false, labels: ["perf"], unread: true, createdAt: now - 86400e3, updatedAt: now - 4 * 3600e3, archivedAt: null, deletedAt: null },
        { workspaceId: "bw-digest", hostId: "mac", title: "Weekday morning digest", scheduleId: "bs-1", pinned: false, createdAt: now - 5 * 86400e3, updatedAt: now - 9 * 3600e3, archivedAt: null, deletedAt: null },
      ];
      const botAgents = [
        { key: "mac:ba-daily", hostId: "mac", id: "ba-daily", workspaceId: "bw-daily", title: "Daily control", status: "idle", provider: "codex", cwd: "/Users/me/.litepaseo-bot", project: ".litepaseo-bot", projectKey: "bot", activityAt: now - 3600e3, model: "gpt-6-astra", thinking: "medium", modeId: "full", attention: false, state: "done", unread: false, lastError: null, pendingPermissions: [] },
        { key: "mac:ba-release", hostId: "mac", id: "ba-release", workspaceId: "bw-release", title: "Cross-platform release", status: "idle", provider: "codex", cwd: "/Users/me/.litepaseo-bot", project: ".litepaseo-bot", projectKey: "bot", activityAt: now - 60e3, model: "gpt-6-astra", thinking: "medium", modeId: "full", attention: false, state: "done", unread: false, lastError: null, pendingPermissions: [], contextUsed: 184_000, contextMax: 1_000_000 },
        { key: "mac:ba-latency", hostId: "mac", id: "ba-latency", workspaceId: "bw-latency", title: "API latency investigation", status: "idle", provider: "pi", cwd: "/Users/me/.litepaseo-bot", project: ".litepaseo-bot", projectKey: "bot", activityAt: now - 4 * 3600e3, model: "anthropic/claude-opus-5-5", thinking: "medium", modeId: null, attention: false, state: "unread", unread: true, lastError: null, pendingPermissions: [] },
        { key: "mac:ba-digest", hostId: "mac", id: "ba-digest", workspaceId: "bw-digest", title: "Weekday morning digest", status: "idle", provider: "pi", cwd: "/Users/me/.litepaseo-bot", project: ".litepaseo-bot", projectKey: "bot", activityAt: now - 9 * 3600e3, model: "anthropic/claude-opus-5-5", thinking: "low", modeId: null, attention: false, state: "done", unread: false, lastError: null, pendingPermissions: [] },
      ];
      const botDispatches = [
        {
          id: "bd-1", botId: "default", botHostId: "mac", botWorkspaceId: "bw-release", botAgentId: "ba-release",
          targetHostId: "build", targetProject: "desktop-launcher", targetWorkspaceId: "w0", targetAgentId: "a0",
          title: "Linux build & smoke test", triggerMessageId: "m-1", baselineActivityAt: now - 240e3, notifyOnFinish: true,
          outcome: "running", callbackStatus: "none", lastError: null, createdAt: now - 190e3, settledAt: null, updatedAt: now - 10e3,
          hostLabel: "build-01", platform: "linux", connected: true, state: "running", workspaceTitle: "Linux build & smoke test", branch: "release/0.22",
        },
        {
          id: "bd-2", botId: "default", botHostId: "mac", botWorkspaceId: "bw-release", botAgentId: "ba-release",
          targetHostId: "mac", targetProject: "desktop-launcher", targetWorkspaceId: "w1", targetAgentId: "a1",
          title: "macOS build & smoke test", triggerMessageId: "m-2", baselineActivityAt: now - 240e3, notifyOnFinish: true,
          outcome: "running", callbackStatus: "none", lastError: null, createdAt: now - 185e3, settledAt: null, updatedAt: now - 12e3,
          hostLabel: "MacBook Pro", platform: "darwin", connected: true, state: "running", workspaceTitle: "macOS build & smoke test", branch: "release/0.22",
        },
        {
          id: "bd-3", botId: "default", botHostId: "mac", botWorkspaceId: "bw-release", botAgentId: "ba-release",
          targetHostId: "mac", targetProject: "litepaseo", targetWorkspaceId: "w2", targetAgentId: "a2",
          title: "Verify SSE reconnect tests", triggerMessageId: "m-3", baselineActivityAt: now - 1800e3, notifyOnFinish: true,
          outcome: "completed", callbackStatus: "delivered", lastError: null, createdAt: now - 1700e3, settledAt: now - 1200e3, updatedAt: now - 1200e3,
          hostLabel: "MacBook Pro", platform: "darwin", connected: true, state: "done", workspaceTitle: "Verify SSE reconnect tests", branch: "main",
          diffStat: { additions: 142, deletions: 28 }, pullRequest: { number: 128, state: "open", checksStatus: "passing" },
        },
      ];
      const botSchedules = [
        {
          id: "bs-1", name: "Weekday morning digest", cron: "0 9 * * 1-5", timezone: "America/Los_Angeles",
          prompt: "Summarize yesterday's commits, open PRs, and failing checks across all hosts.",
          targetMode: "dedicated", targetWorkspaceId: "bw-digest", provider: null, model: null, thinkingOptionId: null, modeId: null,
          maxRuns: null, runCount: 14, expiresAt: null, status: "active", pauseReason: null,
          lastRunAt: now - 9 * 3600e3, nextRunAt: now + 15 * 3600e3, createdAt: now - 20 * 86400e3, updatedAt: now - 9 * 3600e3,
        },
      ];
      return route.fulfill(
        sse(
          { type: "state", state: { config: { enabled: true, hostId: "mac", botCwd: "/Users/me/.litepaseo-bot", provider: "codex", model: "gpt-6-astra", thinkingOptionId: "medium", modeId: "full", enableGenUi: false, createdAt: now - 30 * 86400e3 }, hosts: hosts.map(h => ({ id: h.id, label: h.label, problem: h.state === "connected" ? null : "Host is offline." })) } },
          { type: "threads", generation: "bt", seq: 1, snapshot: botThreads },
          { type: "agents", generation: "ba", seq: 1, snapshot: botAgents },
          { type: "dispatches", generation: "bd", seq: 1, snapshot: botDispatches },
          { type: "schedules", generation: "bs", seq: 1, snapshot: botSchedules },
        ),
      );
    });
    await page.route("**/timeline/stream", (route) =>
      route.fulfill(sse({ type: "ops", ops: [{ type: "reset", epoch: "e", rows: timelineRows, hasOlder: true, startCursor: { epoch: "e", seq: 1 } }] })),
    );
    await page.route("**/suggestion", (route) =>
      route.fulfill({ json: { status: "ready", text: "Great — now wire the board into the sidebar and add a test for it." } }),
    );
    await page.route("**/api/usage**", (route) =>
      route.fulfill({
        json: {
          fetchedAt: new Date().toISOString(),
          unavailableHosts: [],
          accounts: [
            { key: "c", providerId: "codex", name: "Codex", plan: "Pro", source: null, status: "available", error: null, hosts: ["MacBook Pro", "build-01"], windows: [
              { id: "5h", label: "5-hour", shortLabel: "5h", remainingPct: 72, resetsAt: new Date(Date.now() + 2.4 * 3600e3).toISOString(), tone: null },
              { id: "wk", label: "Weekly", shortLabel: "wk", remainingPct: 23, resetsAt: new Date(Date.now() + 4.2 * 86400e3).toISOString(), tone: null },
            ] },
            { key: "a", providerId: "claude", name: "Claude", plan: "Max", source: null, status: "available", error: null, hosts: ["MacBook Pro"], windows: [
              { id: "5h", label: "5-hour", shortLabel: "5h", remainingPct: 96, resetsAt: new Date(Date.now() + 4.1 * 3600e3).toISOString(), tone: null },
              { id: "wk", label: "Weekly", shortLabel: "wk", remainingPct: 61, resetsAt: new Date(Date.now() + 2.2 * 86400e3).toISOString(), tone: null },
              { id: "op", label: "Weekly · Opus", shortLabel: "Opus", remainingPct: 7, resetsAt: new Date(Date.now() + 2.2 * 86400e3).toISOString(), tone: null },
            ] },
          ],
        },
      }),
    );
    await page.route("**/providers", (route) =>
      route.fulfill({
        json: [
          { id: "codex", label: "Codex", status: "ready", defaultModeId: "auto", modes: [{ id: "auto", label: "Auto" }, { id: "read-only", label: "Read only" }], models: [
            { id: "gpt-5-codex", label: "GPT-5 Codex", isDefault: true, thinking: [{ id: "low", label: "Low" }, { id: "medium", label: "Medium" }, { id: "high", label: "High" }], defaultThinkingId: "high" },
            { id: "gpt-5", label: "GPT-5", isDefault: false, thinking: [], defaultThinkingId: null },
          ] },
          { id: "pi", label: "Pi", status: "ready", defaultModeId: null, modes: [], models: [{ id: "sonnet", label: "Claude Sonnet", isDefault: true, thinking: [], defaultThinkingId: null }] },
        ],
      }),
    );
    await page.route("**/fs/list?*", (route) => {
      const path = new URL(route.request().url()).searchParams.get("path");
      const entries = path === "src"
        ? [{ name: "server", path: "src/server", kind: "directory", size: 0 }, { name: "web", path: "src/web", kind: "directory", size: 0 }, { name: "main.ts", path: "src/main.ts", kind: "file", size: 812 }]
        : [
            { name: "docs", path: "docs", kind: "directory", size: 0 },
            { name: "src", path: "src", kind: "directory", size: 0 },
            { name: "tests", path: "tests", kind: "directory", size: 0 },
            { name: "package.json", path: "package.json", kind: "file", size: 1853 },
            { name: "README.md", path: "README.md", kind: "file", size: 6879 },
            { name: "tsconfig.json", path: "tsconfig.json", kind: "file", size: 412 },
          ];
      return route.fulfill({ json: { path, entries, truncated: false } });
    });
    await page.route("**/fs/read?*", (route) =>
      route.fulfill({ json: { path: "package.json", kind: "text", mime: "application/json", size: 1853, text: JSON.stringify({ name: "litepaseo", version: "0.1.1", type: "module", scripts: { build: "vp build", test: "node --test" } }, null, 2) } }),
    );
    await page.route("**/api/schedules", (route) =>
      route.fulfill({
        json: [{
          hostId: "mac",
          error: null,
          schedules: [
            { id: "s1", name: "Daily check-in", prompt: "Run tasks/daily-checkin and report.", cadence: { type: "cron", expression: "0 10 * * *", timezone: "America/Los_Angeles" }, target: { type: "new-agent", config: { provider: "pi", cwd: "/home/me/code/automation" } }, status: "active", nextRunAt: new Date(Date.now() + 5 * 3600_000).toISOString(), lastRunAt: new Date(Date.now() - 19 * 3600_000).toISOString() },
            { id: "s2", name: "Weekly dependency audit", prompt: "Audit npm dependencies.", cadence: { type: "cron", expression: "0 9 * * 1", timezone: "America/Los_Angeles" }, target: { type: "new-agent", config: { provider: "codex", cwd: "/home/me/code/litepaseo" } }, status: "paused", nextRunAt: null, lastRunAt: new Date(Date.now() - 6 * 86400_000).toISOString() },
          ],
        }, { hostId: "gpu", schedules: [], error: "Host is offline" }],
      }),
    );
    await page.route("**/terminals?*", (route) => route.fulfill({ json: [{ id: "t1", name: "zsh", title: "zsh", cwd: "/home/me/code/litepaseo" }] }));
    await page.route("**/terminals/t1/stream?*", (route) =>
      route.fulfill({
        status: 200,
        headers: { "content-type": "text/event-stream" },
        body: `data: ${JSON.stringify({ t: "reset" })}\n\ndata: ${JSON.stringify({ t: "o", d: Buffer.from("\u001b[32m~/code/litepaseo\u001b[0m main\r\n\u276f npm test\r\n\r\n> litepaseo@0.1.1 test\r\n\u001b[32m\u2714\u001b[0m 87 tests passed\r\n\r\n\u001b[32m~/code/litepaseo\u001b[0m main\r\n\u276f ").toString("base64") })}\n\n`,
      }),
    );
    await page.route("**/agents/*/config", (route) =>
      route.fulfill({
        json: {
          models: [
            { id: "gpt-6-astra", label: "GPT-6-Astra", thinking: [{ id: "low", label: "low" }, { id: "medium", label: "medium" }, { id: "high", label: "high" }], defaultThinkingId: "medium" },
            { id: "anthropic/claude-opus-5-5", label: "Claude Opus 5.5", thinking: [{ id: "medium", label: "medium" }], defaultThinkingId: "medium" },
          ],
          modes: [{ id: "full", label: "Full Access" }, { id: "ask", label: "Ask" }],
          features: [
            { type: "select", id: "speed", label: "Speed", value: "normal", options: [{ id: "normal", label: "Normal" }, { id: "fast", label: "Fast" }] },
            { type: "toggle", id: "plan", label: "Plan", value: false },
          ],
        },
      }),
    );
    await page.route("**/image?path=*", (route) =>
      route.fulfill({ status: 200, contentType: "image/png", body: readFileSync(resolve("public/icons/icon-512.png")) }),
    );
    await page.route("**/project-icon?*", (route) =>
      route.request().url().includes("litepaseo")
        ? route.fulfill({ status: 200, contentType: "image/png", body: readFileSync(resolve("public/icons/icon-192.png")) })
        : route.fulfill({ status: 204, body: "" }),
    );
    await page.route("**/attachments/capabilities", (route) =>
      route.fulfill({ json: { images: true, files: true, maxBytes: 8 * 1024 * 1024 } }),
    );
    await page.route("**/attachments", (route) =>
      route.fulfill({ json: { id: "att-1", name: "trace.log", size: 18_432 } }),
    );
    await page.route("**/projects", (route) =>
      route.fulfill({ json: projects.map((name) => ({ key: name, name, rootPath: `/home/me/code/${name}`, kind: "git" })) }),
    );
    await page.goto(`http://127.0.0.1:${port}`);
    try {
      await steps(page);
    } catch (error) {
      await page.screenshot({ path: join(out, name + "-failed.png") });
      throw error;
    }
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(out, name + ".png") });
    await context.close();
  };
  const token = readFileSync(join(directory, "token"), "utf8");
  const login = async (page) => {
    await page.getByLabel("Server access token").fill(token);
    await page.getByRole("button", { name: "Connect", exact: true }).click();
    await page.getByText(titles[0]).first().waitFor();
  };
  const openChat = async (page) => {
    await login(page);
    await page.locator("button.session", { hasText: "Fix flaky websocket" }).first().click();
    await page.locator(".row-todo").waitFor();
    await page.locator(".row-suggestion.is-ready").waitFor();
  };
  const desktop = { viewport: { width: 1440, height: 900 } };
  const mobile = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };
  // Curated demo conversation for the README, rendered by the actual UI.
  // Regenerate: SCREENS=readme node tests/screens.mjs docs/images
  const readmeRows = [
    row({ type: "user_message", text: "Fix the flaky websocket reconnect test. Keep the change small and check that subscriptions recover after a disconnect." }),
    row({ type: "tool_call", callId: "readme-read", name: "read", status: "completed", error: null, detail: { type: "read", filePath: "src/web/event-stream.ts" } }),
    row({ type: "assistant_message", text: "The reconnect handler was opening a second subscription before the first one closed. I updated the cleanup so each host keeps **one active stream**.\n\n```ts\nfunction reconnect() {\n  stream?.close();\n  stream = connect({ afterSeq: lastSequence });\n}\n```\n\nThe browser resumes from its last sequence number, so messages received during a disconnect are replayed in order." }),
    row({ type: "tool_call", callId: "readme-test", name: "shell", status: "completed", error: null, detail: { type: "shell", command: "npm test", exitCode: 0 } }),
    row({ type: "assistant_message", text: "**All 32 tests pass.** The reconnect test now waits for the stream to recover instead of relying on a fixed delay.\n\n- Subscriptions recover after a disconnect\n- Replayed events appear once, in order\n- Cleanup closes the previous connection" }),
  ];
  const openReadme = async (page) => {
    await login(page);
    await page.locator("button.session", { hasText: "Fix flaky websocket" }).first().click();
    await page.getByText("All 32 tests pass.", { exact: true }).waitFor();
    await page.locator(".agent-controls .provider-icon").waitFor();
  };
  for (const colorScheme of ["light", "dark"]) {
    await shoot(`readme-${colorScheme}`, { viewport: { width: 1280, height: 860 }, deviceScaleFactor: 1, colorScheme, timelineRows: readmeRows }, openReadme);
  }
  // Curated Interactive UI (```app) showcase for the README.
  // Regenerate: SCREENS=readme-genui node tests/screens.mjs docs/images
  const readmeGenUiRows = [
    row({
      type: "user_message",
      text: 'Build a token-bucket rate limiter simulator so I can tune capacity, refill rate, and burst size.\n\n<system-notice kind="ui-spec" title="Interactive UI enabled">\nInteractive UI instructions enabled for this turn.\n</system-notice>',
    }),
    row({
      type: "assistant_message",
      text: [
        "Here is an interactive simulator. Adjust the sliders or fire a burst to test 429 rejections, then click **Draft config** to drop the parameters into your composer:",
        "",
        '```app title="Token Bucket Rate Limiter"',
        "<style>",
        "  .wrap { display: grid; gap: 14px; }",
        "  .top { display: grid; grid-template-columns: 150px 1fr; gap: 16px; align-items: center; }",
        "  .bucket-box { display: flex; flex-direction: column; align-items: center; padding: 10px; border: 1px solid var(--border); border-radius: 10px; background: var(--surface-1); }",
        "  .controls { display: grid; gap: 10px; }",
        "  .ctrl { display: grid; gap: 4px; }",
        "  .ctrl-head { display: flex; justify-content: space-between; font-size: 12.5px; color: var(--fg-muted); }",
        "  .ctrl-head strong { color: var(--fg); font-family: var(--mono); }",
        "  input[type=range] { width: 100%; accent-color: var(--accent); padding: 0; border: 0; background: transparent; }",
        "  .metrics { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; }",
        "  .metric { padding: 8px 10px; border: 1px solid var(--border); border-radius: 8px; background: var(--surface-1); }",
        "  .metric-label { font-size: 11px; color: var(--fg-muted); }",
        "  .metric-val { font-size: 16px; font-weight: 600; font-family: var(--mono); margin-top: 2px; }",
        "  .ok { color: var(--accent); } .bad { color: var(--danger); }",
        "  .bar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }",
        "  .primary { background: var(--accent); color: var(--accent-fg); border-color: var(--accent); font-weight: 500; }",
        "  .log { font-family: var(--mono); font-size: 11.5px; color: var(--fg-muted); padding: 8px 10px; border-radius: 8px; background: var(--code-bg, var(--surface-2)); }",
        "</style>",
        '<div class="wrap">',
        '  <div class="top">',
        '    <div class="bucket-box">',
        '      <svg viewBox="0 0 120 130" width="108" height="116">',
        '        <defs><clipPath id="clip"><rect x="18" y="14" width="84" height="102" rx="10"/></clipPath></defs>',
        '        <rect x="18" y="14" width="84" height="102" rx="10" fill="var(--surface-2)" stroke="var(--border-strong, var(--border))" stroke-width="2"/>',
        '        <rect x="18" y="48" width="84" height="68" fill="var(--accent)" opacity="0.28" clip-path="url(#clip)"/>',
        '        <line x1="18" y1="48" x2="102" y2="48" stroke="var(--accent)" stroke-width="2.5" clip-path="url(#clip)"/>',
        '        <text x="60" y="70" text-anchor="middle" fill="var(--fg)" font-size="16" font-weight="600" font-family="var(--mono)">6.8 / 10</text>',
        '        <text x="60" y="88" text-anchor="middle" fill="var(--fg-muted)" font-size="10">tokens</text>',
        "      </svg>",
        "    </div>",
        '    <div class="controls">',
        '      <div class="ctrl"><div class="ctrl-head"><span>Bucket capacity</span><strong>10</strong></div><input type="range" min="2" max="30" value="10"/></div>',
        '      <div class="ctrl"><div class="ctrl-head"><span>Refill rate (tokens / sec)</span><strong>2.5</strong></div><input type="range" min="0.5" max="10" step="0.5" value="2.5"/></div>',
        '      <div class="ctrl"><div class="ctrl-head"><span>Burst size</span><strong>4</strong></div><input type="range" min="1" max="12" value="4"/></div>',
        "    </div>",
        "  </div>",
        '  <div class="metrics">',
        '    <div class="metric"><div class="metric-label">Allowed</div><div class="metric-val ok">18</div></div>',
        '    <div class="metric"><div class="metric-label">Rate-limited (429)</div><div class="metric-val bad">2</div></div>',
        '    <div class="metric"><div class="metric-label">Pass rate</div><div class="metric-val">90%</div></div>',
        "  </div>",
        '  <div class="bar">',
        '    <button class="primary">Send 1 request</button><button>Send burst (4)</button><button>Clear stats</button>',
        '    <span style="flex:1"></span>',
        "    <button>Draft config</button><button>Ask agent to implement</button>",
        "  </div>",
        '  <div class="log">Burst of 4: 2 allowed, 2 rejected (429) — refilling at 2.5 tok/s.</div>',
        "</div>",
        "```",
      ].join("\n"),
    }),
  ];
  const openReadmeGenUi = async (page) => {
    await login(page);
    await page.locator("button.session", { hasText: "Fix flaky websocket" }).first().click();
    const card = page.locator(".genui-card");
    await card.waitFor();
    await card.frameLocator("iframe.genui-frame").locator(".bucket-box").waitFor();
    await page.waitForTimeout(250);
  };
  for (const colorScheme of ["light", "dark"]) {
    await shoot(`readme-genui-${colorScheme}`, { viewport: { width: 1280, height: 760 }, deviceScaleFactor: 1, colorScheme, timelineRows: readmeGenUiRows }, openReadmeGenUi);
  }
  // Curated LitePaseo Bot showcase for the README.
  // Regenerate: SCREENS=readme-bot node tests/screens.mjs docs/images
  const readmeBotRows = [
    row({
      type: "user_message",
      text: "Run the desktop launcher build and smoke tests on both Linux and macOS, and summarize any failures.",
    }),
    row({
      type: "tool_call",
      callId: "bc1",
      name: "read",
      status: "completed",
      error: null,
      detail: { type: "read", filePath: "projects.md" },
    }),
    row({
      type: "tool_call",
      callId: "bc2",
      name: "shell",
      status: "completed",
      error: null,
      detail: {
        type: "shell",
        command: 'node .local/bin/lpbot.mjs dispatch --host build-01 --project desktop-launcher --title "Linux build & smoke test" --provider codex --model gpt-6-astra --prompt -',
        exitCode: 0,
        output: '{"dispatchId":"bd-1","hostId":"build","workspaceId":"w0","agentId":"a0"}',
      },
    }),
    row({
      type: "tool_call",
      callId: "bc3",
      name: "shell",
      status: "completed",
      error: null,
      detail: {
        type: "shell",
        command: 'node .local/bin/lpbot.mjs dispatch --host mac --project desktop-launcher --title "macOS build & smoke test" --provider codex --model gpt-6-astra --prompt -',
        exitCode: 0,
        output: '{"dispatchId":"bd-2","hostId":"mac","workspaceId":"w1","agentId":"a1"}',
      },
    }),
    row({
      type: "assistant_message",
      text: [
        "Dispatched parallel test runs on both platforms:",
        "",
        "- **build-01 (linux)** — `desktop-launcher` (`release/0.22`), building and running Linux smoke tests.",
        "- **MacBook Pro (darwin)** — `desktop-launcher` (`release/0.22`), building and running macOS smoke tests.",
        "",
        "Both sessions are open as ordinary workspaces under `desktop-launcher` if you want to inspect live logs or diffs. You'll get one summary notification once both platforms report back.",
      ].join("\n"),
    }),
  ];
  const openReadmeBot = async (page) => {
    await login(page);
    await page.getByRole("tab", { name: /^Bot/ }).click();
    await page.locator(".bot-threads").getByRole("button", { name: "Cross-platform release", exact: true }).click();
    await page.locator(".bot-waiting").waitFor();
    await page.locator(".bot-waiting").getByRole("button", { name: "Dispatched", exact: true }).click();
    await page.locator(".bot-panel").waitFor();
    await page.getByText("Dispatched parallel test runs on both platforms:").waitFor();
    await page.waitForTimeout(200);
  };
  for (const colorScheme of ["light", "dark"]) {
    await shoot(`readme-bot-${colorScheme}`, { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, colorScheme, timelineRows: readmeBotRows }, openReadmeBot);
  }
  const openBotCollapsed = async (page) => {
    await login(page);
    await page.getByRole("tab", { name: /^Bot/ }).click();
    await page.locator(".bot-threads").getByRole("button", { name: "Cross-platform release", exact: true }).click();
    await page.locator(".bot-waiting").waitFor();
    await page.getByText("Dispatched parallel test runs on both platforms:").waitFor();
    await page.waitForTimeout(200);
  };
  await shoot("bot-collapsed-dark", { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, colorScheme: "dark", timelineRows: readmeBotRows }, openBotCollapsed);
  await shoot("bot-mobile-dark", { ...mobile, colorScheme: "dark", timelineRows: readmeBotRows }, async (page) => {
    await login(page);
    await page.getByRole("tab", { name: /^Bot/ }).click();
    await page.locator(".bot-threads").getByRole("button", { name: "Cross-platform release", exact: true }).waitFor();
  });
  await shoot("login", desktop, async () => {});
  await shoot("desktop-empty", desktop, login);
  await shoot("desktop-chat", desktop, openChat);
  await shoot("desktop-chat-dark", { ...desktop, colorScheme: "dark" }, openChat);
  const openRunning = async (page) => {
    await login(page);
    await page.locator("button.session", { hasText: titles[0] }).first().click();
    await page.locator(".timeline-working").waitFor();
    await page.getByLabel("Choose attachments").setInputFiles({ name: "trace.log", mimeType: "text/plain", buffer: Buffer.alloc(18_432, 97) });
    await page.locator(".attachment-item").waitFor();
  };
  await shoot("desktop-chat-running", desktop, openRunning);
  await shoot("desktop-chat-running-dark", { ...desktop, colorScheme: "dark" }, openRunning);
  await shoot("mobile-chat-running", mobile, openRunning);
  await shoot("desktop-hover-card", { ...desktop, colorScheme: "dark" }, async (page) => {
    await openChat(page);
    await page.locator("button.session").nth(2).hover();
    await page.locator(".thread-card").waitFor();
  });
  await shoot("desktop-tool-open", desktop, async (page) => {
    await openChat(page);
    await page.locator(".row-tool.is-failed summary").click();
    await page.locator(".row-tool.is-completed summary", { hasText: "host-directory" }).click();
  });
  for (const palette of ["graphite", "indigo", "ocean", "ember"]) {
    await shoot(`palette-${palette}-light`, { ...desktop, palette }, openChat);
    await shoot(`palette-${palette}-dark`, { ...desktop, colorScheme: "dark", palette }, openChat);
  }
  await shoot("desktop-files", { ...desktop, colorScheme: "dark" }, async (page) => {
    await openChat(page);
    await page.getByRole("button", { name: "Files", exact: true }).click();
    await page.getByRole("treeitem", { name: /src/ }).first().click();
    await page.getByRole("treeitem", { name: /main.ts/ }).waitFor();
  });
  await shoot("desktop-file-open", desktop, async (page) => {
    await openChat(page);
    await page.getByRole("button", { name: "Files", exact: true }).click();
    await page.getByRole("treeitem", { name: /package.json/ }).click();
    await page.locator(".file-view .code-gutter").waitFor();
  });
  await shoot("desktop-terminal", { ...desktop, colorScheme: "dark" }, async (page) => {
    await openChat(page);
    await page.getByRole("button", { name: "Terminal", exact: true }).click();
    await page.locator(".xterm-rows").getByText("87 tests passed").waitFor();
  });
  await shoot("desktop-schedules", desktop, async (page) => {
    await login(page);
    await page.getByRole("button", { name: "Schedules" }).click();
    await page.getByText("Daily check-in").waitFor();
  });
  await shoot("desktop-schedule-edit", desktop, async (page) => {
    await login(page);
    await page.getByRole("button", { name: "Schedules" }).click();
    await page.getByRole("button", { name: "Edit schedule" }).first().click();
    await page.getByText("Edit schedule", { exact: true }).waitFor();
  });
  await shoot("desktop-hosts", desktop, async (page) => {
    await login(page);
    await page.getByRole("button", { name: /Hosts/ }).click();
  });
  const openPlan = async page => {
    await login(page);
    await page.getByRole("tab", { name: "Board", exact: true }).click();
    await page.getByRole("radio", { name: "Plan" }).click();
    await page.locator(".plan-bot").waitFor();
  };
  await shoot("desktop-board-plan", desktop, openPlan);
  await shoot("mobile-board-plan", mobile, openPlan);
  await shoot("desktop-board", desktop, async (page) => {
    await login(page);
    await page.getByRole("tab", { name: "Board", exact: true }).click();
    await page.locator(".task-card").first().waitFor();
  });
  await shoot("desktop-board-dark", { ...desktop, colorScheme: "dark" }, async (page) => {
    await login(page);
    await page.getByRole("tab", { name: "Board", exact: true }).click();
    await page.locator(".task-card").first().waitFor();
  });
  await shoot("mobile-board", mobile, async (page) => {
    await login(page);
    await page.getByRole("tab", { name: "Board", exact: true }).click();
    await page.locator(".task-card").first().waitFor();
  });
  await shoot("usage-open", desktop, async (page) => {
    await login(page);
    await page.locator(".usage-summary").click();
    await page.getByText("Usage left").waitFor();
  });
  await shoot("desktop-host-filter", desktop, async (page) => {
    await login(page);
    await page.getByRole("button", { name: "View options" }).click();
    await page.getByRole("radio", { name: /build-01/ }).click();
  });
  const openNew = async (page) => {
    await login(page);
    await page.getByRole("button", { name: /^New session/ }).first().click();
    await page.waitForFunction(() => document.querySelector(".sheet select")?.value);
    await page.getByLabel("First message").fill("Add a host filter to the sidebar and keep switching O(1).");
  };
  await shoot("new-session", desktop, openNew);
  await shoot("new-session-dark", { ...desktop, colorScheme: "dark" }, openNew);
  await shoot("new-session-mobile", mobile, openNew);
  const openSettings = async (page) => {
    await login(page);
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByText("Push notifications").waitFor();
  };
  await shoot("settings", desktop, openSettings);
  await shoot("settings-mobile-dark", { ...mobile, colorScheme: "dark" }, openSettings);
  await shoot("login-code", mobile, async (page) => {
    await page.route("**/api/auth", (route) => route.fulfill({ json: { authenticated: false, totp: true } }));
    await page.reload();
    await page.getByLabel("Authenticator code").fill("1234");
  });
  const collapseAll = async (page) => {
    await login(page);
    for (let i = 0; i < 12; i++) {
      const open = page.locator(".group-row:not(.collapsed) .group-toggle");
      if (!(await open.count())) break;
      await open.first().click();
    }
  };
  await shoot("project-menu-dark", { ...desktop, colorScheme: "dark" }, async (page) => {
    await login(page);
    const group = page.locator(".group-row").first();
    await group.hover();
    await group.locator(".group-more").click();
    await page.getByRole("menu").waitFor();
  });
  const projectConfig = {
    worktree: { setup: ["npm ci", "cp ../.env .env"], teardown: [] },
    scripts: { dev: { type: "service", command: "npm run dev", port: 5173 }, test: { command: "npm test" } },
    metadataGeneration: { commitMessage: { instructions: "Use Conventional Commits with a scope" } },
  };
  const openProjectSettings = async (page) => {
    await page.route("**/project-config**", (route) =>
      route.fulfill({ json: { rootPath: "/home/me/code/litepaseo", config: projectConfig, revision: { mtimeMs: 1, size: 1 }, uncommittedSetup: true } }),
    );
    await login(page);
    const group = page.locator(".group-row").first();
    await group.hover();
    await group.locator(".group-more").click();
    await page.getByRole("menuitem", { name: "Project settings…" }).click();
    await page.locator("#ps-setup").waitFor();
  };
  await shoot("project-settings", desktop, openProjectSettings);
  await shoot("project-settings-dark", { ...desktop, colorScheme: "dark" }, openProjectSettings);
  await shoot("project-settings-mobile", mobile, openProjectSettings);
  await shoot("project-edit", desktop, async (page) => {
    await openProjectSettings(page);
    await page.getByRole("button", { name: "Edit project" }).click();
    await page.getByLabel("Project name").fill("LitePaseo");
  });
  await shoot("project-edit-mobile-dark", { ...mobile, colorScheme: "dark" }, async (page) => {
    await openProjectSettings(page);
    await page.getByRole("button", { name: "Edit project" }).click();
    await page.getByLabel("Project name").waitFor();
  });
  await shoot("project-script-edit-dark", { ...desktop, colorScheme: "dark" }, async (page) => {
    await openProjectSettings(page);
    await page.locator(".ps-script-main").first().click();
    await page.getByLabel("Script name").waitFor();
  });
  await shoot("thread-menu", desktop, async (page) => {
    await openChat(page);
    await page.getByRole("button", { name: "Thread actions" }).click();
    await page.getByRole("menu").waitFor();
  });
  await shoot("thread-menu-dark", { ...desktop, colorScheme: "dark" }, async (page) => {
    await login(page);
    const row = page.locator("button.session").nth(2);
    const box = await row.boundingBox();
    await row.click({ button: "right", position: { x: box.width - 60, y: 20 } });
    await page.getByRole("menu").waitFor();
  });
  const openConfirm = async (page) => {
    await openChat(page);
    await page.getByRole("button", { name: "Thread actions" }).click();
    await page.getByRole("menuitem", { name: "Archive…" }).click();
    await page.getByRole("alertdialog").waitFor();
  };
  await shoot("confirm", desktop, openConfirm);
  await shoot("confirm-mobile-dark", { ...mobile, colorScheme: "dark" }, openConfirm);
  await shoot("conversation-search", desktop, async (page) => {
    await openChat(page);
    await page.getByRole("button", { name: "Search conversation", exact: true }).click();
    await page.locator(".conversation-search").waitFor();
  });
  await shoot("rename", desktop, async (page) => {
    await openChat(page);
    await page.getByRole("button", { name: "Thread actions" }).click();
    await page.getByRole("menuitem", { name: "Rename…" }).click();
    await page.getByRole("dialog", { name: "Rename thread" }).waitFor();
  });
  await shoot("agent-tabs", desktop, async (page) => {
    await login(page);
    await page
      .locator("button.session")
      .filter({ has: page.locator(".session-title", { hasText: /^Fix flaky websocket reconnect test$/ }) })
      .click();
    await page.getByRole("navigation", { name: "Tabs" }).waitFor();
  });
  await shoot("sidebar-collapsed", desktop, collapseAll);
  await shoot("sidebar-collapsed-dark", { ...desktop, colorScheme: "dark" }, collapseAll);
  await shoot("mobile-list", mobile, login);
  await shoot("mobile-chat", mobile, openChat);
  await shoot("mobile-chat-dark", { ...mobile, colorScheme: "dark" }, openChat);
  await shoot("desktop-forced-dark", desktop, async (page) => {
    await openChat(page);
    await page.getByRole("button", { name: "Theme: system" }).click();
    await page.getByRole("button", { name: "Theme: light" }).click();
  });
  // Schedules and Hosts open from the sidebar footer, which a phone keeps on screen.
  await shoot("mobile-schedules", mobile, async (page) => {
    await login(page);
    await page.getByRole("button", { name: "Schedules" }).click();
    await page.getByText("Daily check-in").waitFor();
  });
  await shoot("mobile-hosts", mobile, async (page) => {
    await login(page);
    await page.getByRole("button", { name: /Hosts/ }).click();
  });
  await shoot("mobile-list-dark", { ...mobile, colorScheme: "dark" }, login);
  await shoot("login-dark", { ...desktop, colorScheme: "dark" }, async () => {});
  await shoot("desktop-hosts-dark", { ...desktop, colorScheme: "dark" }, async (page) => {
    await login(page);
    await page.getByRole("button", { name: /Hosts/ }).click();
  });
  console.log("screens written to", out);
} finally {
  await browser?.close();
  run("stop");
  rmSync(directory, { recursive: true, force: true });
}
