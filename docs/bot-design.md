# LitePaseo Bot Design

Status: Approved — Phase 0 Spike Verified on Paseo `0.21.6` (Ready for Phase 1 Implementation)  
Protocol floor: Latest Paseo (`0.21.6+`, no legacy pre-0.21 daemon compatibility required)

## 1. Overview & Goals

LitePaseo Bot adds a **single, cross-host coordinator** above ordinary Paseo projects. It turns a multi-host Paseo setup into a unified control plane where one Bot coordinates work, maintains durable multi-file knowledge, runs scheduled tasks, and dispatches execution to ordinary Paseo workspaces on any connected host.

### Core Product Decisions

1. **Single Bot, Equal Threads (No Privileged Main Thread)**
   - One coordinator Bot per LitePaseo instance (no multi-bot fleets, groups, or persona galleries).
   - Inside the Bot view, all threads are equal **Bot Threads** (supporting **Pin**, **Rename**, **Archive / Restore**, and **Delete**). Users who want a persistent inbox thread can pin one; project- or topic-scoped threads isolate context while sharing the same knowledge repository.
2. **Zero External IM Connectors**
   - LitePaseo is already a fast, mobile-friendly PWA with Web Push, dictation, and Cloudflare Access support. No Slack, Telegram, Discord, Feishu, or cloud relay connectors.
3. **Zero LLM Integration in LitePaseo & Zero Paseo Daemon Plugins**
   - Bot conversations run as Paseo agents (reusing existing Claude Code, Codex, Pi, Antigravity, etc. subscriptions and LitePaseo's existing `ConversationView`, timeline streaming, provider switching, rewind, `/ui`, and permission UI).
4. **Clean-Machine Compatible (No Same-Machine Assumption)**
   - LitePaseo service may run on a clean server/container with **no local Paseo daemon**.
   - During onboarding ("Enable Bot"), the user selects one connected Paseo host as the **Bot Host**. The Bot's agent sessions and knowledge repository live on that host, while LitePaseo acts as a **star-hub bridge** so the Bot can inspect, create projects on, and dispatch/monitor agents across **all** connected Paseo hosts—even when daemons cannot reach each other or reach LitePaseo over HTTP.
5. **Strict Separation Above Paseo Projects**
   - Bot threads and the Bot's knowledge directory **never appear in ordinary LitePaseo project/workspace lists** (sidebar, Kanban, Empty Projects, New Session projects, Add Project suggestions, Command Center regular lists, archived searches).
   - For exclusive Bot directories created by LitePaseo, Bot workspaces use Paseo's `background: true` so official Paseo Desktop/CLI also hide them by default.
   - Dispatched sub-agents run in **ordinary, visible Paseo workspaces** (default `isolation: "local"`, with `worktree` retained as an explicit option) under their target projects so users can inspect diffs, files, terminals, and full timelines normally.
6. **Multi-File Git Knowledge Repository (Not a Single `MEMORY.md`)**
   - Automatically scaffolded in `~/.litepaseo-bot` (customizable) on the chosen Bot Host with a layered Markdown layout (`AGENTS.md`, `projects.md`, `workflows/`, `projects/`, `tasks/`, `templates/`, `skills/`, `.local/`), designed for multi-project, multi-platform workflows and extensible by advanced users.

### Non-Goals (v1)

- Multiple isolated Bots / team-shared Bot ACLs.
- External chat platform connectors (Slack/Telegram/GitHub App/Linear App/email).
- Automatic hidden cross-thread memory rewriting (durable context stays explicit in versioned Markdown files).
- Destructive remote operations via Bot bridge (`removeProject`, remote file deletion, daemon config/password mutation).

---

## 2. Architecture & Process Topology

```text
                Browser / Mobile PWA (Vue 3 + SSE + Web Push)
                                    │
                                    ▼
        ┌───────────────────────────────────────────────────────┐
        │          LitePaseo Service (Clean Machine OK)         │
        │  · BotManager    (config, lifecycle, repo sync)       │
        │  · BotBridge     (Paseo file-mailbox RPC processor)   │
        │  · BotDispatcher (cross-host attempts + onTransition) │
        │  · BotScheduler  (LitePaseo-managed cron occurrences) │
        │  · SQLite (v2)   (bot_threads, bot_dispatches,        │
        │                   bot_bridge_requests, bot_schedules) │
        └──────────────┬─────────────────────────┬──────────────┘
                       │ Existing Paseo Client   │ Existing Paseo Client
                       │ (WS / SSH / Relay)      │ (WS / SSH / Relay)
                       ▼                         ▼
        ┌─────────────────────────────┐   ┌─────────────────────────────┐
        │   Bot Host (e.g. Host A)    │   │  Target Host (e.g. Host B)  │
        │  ~/.litepaseo-bot/          │   │  Ordinary Paseo Projects    │
        │   · Knowledge Repo (Git)    │   │   · Visible workspaces      │
        │   · .local/bin/lpbot.mjs    │   │   · Normal agents           │
        │   · .local/bridge/{req,res} │   │     (no LitePaseo install)  │
        │  Bot Thread Agents          │   │                             │
        │   (background: true, env)   │   │                             │
        └─────────────────────────────┘   └─────────────────────────────┘
```

### Key Architectural Properties

- **No reverse network required**: Communication between the Bot agent on Host A and LitePaseo Service rides over LitePaseo's **existing** outbound Paseo connection (`driver.observeFile` + `driver.readFile` + `driver.writeFile`). Host A never connects back to LitePaseo over HTTP, and Host A & Host B never need to connect to each other.
- **No `litepaseo` CLI required on Host A or Host B**: LitePaseo auto-writes a ~70-line, zero-dependency Node.js transport script (`.local/bin/lpbot.mjs`) into `~/.litepaseo-bot/.local/bin/lpbot.mjs`.
- **99% of bridge logic lives in LitePaseo Service**: `.local/bin/lpbot.mjs` is a dumb `argv + stdin` forwarder. Adding commands, updating `--help`, changing validation, or fixing dispatch bugs takes effect immediately upon upgrading LitePaseo.
- **Single remote-FS code path**: LitePaseo reads/writes `~/.litepaseo-bot` through the Bot Host's Paseo driver (`listDirectory`, `readFile`, `writeFile`, `createFileEntry`, `renameFileEntry`, `deleteFileEntry`, `listCheckoutCommits`, `getCheckoutDiff`), so same-machine and remote-machine deployments share one code path.

---

## 3. Capability Matrix & Onboarding ("Enable Bot")

### 3.1 Protocol & Capability Requirements (Latest Paseo Floor)

LitePaseo Bot targets **latest Paseo (`0.21.6+` / `main`)** across both the Bot Host and Target Hosts—no legacy pre-0.21 fallback paths are maintained. All required SDK/daemon capabilities are verified at connect/onboarding time with clear upgrade prompts if a host is outdated:

- **Bot Host**: `features.backgroundWorkspaces`, `features.entityMetadata`, `features.creationLifecycle`, `features.workspaceFileEditing`, `features.fsEntryOps`, `features.nonAgentMessageQueue`, plus optional Git/status features (`commitsList`, `checkoutDiffAll`, `workspacePinning`, `workspaceRecovery`, `daemonStatusRpc`, `agentProfiles`).
- **Target Hosts**: `features.backgroundWorkspaces` (always pass `background: false` explicitly on target workspace creation), `features.creationLifecycle`, `features.nonAgentMessageQueue`, `features.projectList` (and `projectAdd`/`projectCreateDirectory`/`projectGithubClone`/`workspaceFileEditing`/`agentProfiles` as invoked).
- **Important Paseo upstream note (`v0.21.1 → v0.21.6` & `main`)**:
  - No breaking protocol or client SDK changes exist between `0.21.1` and `0.21.6`; `0.21.4–0.21.6` add directly helpful fixes (`#13199` provider-switch options, `#13262` idempotent promptless create retry, `#13284` queued-prompt archived notifications, `#13330` archived worktree suggestion cleanup, `#13341` long-history prompt latency, `#13453` mid-stream notice splitting, `#13571` Codex steer dedupe).
  - Upstream commit `cdd42fb` (`#11516`, post-`0.21.6` `main`) revealed that **Codex's `shell_environment_policy` strips non-whitelisted / `*TOKEN*`/`*SECRET*`/`*KEY*` env vars from tool subprocesses**, which is why Paseo explicitly forwards `PASEO_AGENT_ID` via `-c shell_environment_policy.set.PASEO_AGENT_ID=...`. Section 5 & 6 account for this directly.

### 3.2 Enable Flow

When Bot is not yet enabled, clicking the top-level **Bot** entry opens an onboarding view:

1. **Choose Bot Host**: Select any connected Paseo host meeting the Bot Host capability gate (ineligible hosts are shown with the exact missing capability / upgrade hint).
2. **Choose Directory** (default: `~/.litepaseo-bot`):
   - **Create new exclusive directory** (recommended default): LitePaseo resolves the host home directory best-effort via `getDirectorySuggestions` (or asks the user to confirm/enter an absolute path when suggestions do not identify a home directory), then creates missing path segments iteratively using `driver.createFileEntry(..., kind: "directory")`. **Do not** use `createProjectDirectory` here so Paseo does not unnecessarily register an empty visible project.
   - **Use existing directory in place** (optional, for migrating an existing `dev_portal`): Points Bot at an existing directory on the Bot Host without overwriting files. (Remote recursive "Copy existing directory" is excluded from v1 because Paseo has no recursive copy RPC; note in UI that an already-registered visible directory may remain visible in official Paseo Desktop/CLI while remaining hidden inside LitePaseo.)
3. **Choose Default Launch Settings**:
   - Pick default `provider`, `model`, optional `thinkingOptionId` and `modeId` (or prefill from one of the Bot Host's live Paseo Agent Profiles read via `(await driver.getDaemonConfig()).config.agentProfiles` when `features.agentProfiles` is present).
4. **Scaffold & Sync**:
   - Seed missing preset knowledge files without overwriting existing files; if `.gitignore` already exists, ensure `.local/` is present without clobbering existing rules.
   - Write `.local/bin/lpbot.mjs` and initialize `.local/bridge/{req,res,wakeup}`.
   - Run initial `projects.md` sync across all currently connected hosts.
   - Git initialization: Explicit user-initiated action (either a button in the Knowledge panel or performed by the Bot in chat)—no silent remote shell execution during onboarding. Knowledge browsing/editing works cleanly whether or not `.git` exists.
5. **Activate**:
   - Persist `bot_config` in SQLite `settings`, increment `configGeneration`, **restart the Bot Host's directory mirrors** so partitioning switches cleanly to Bot mode, start `BotBridge` + `BotDispatcher` + `BotScheduler`, and open a ready-to-chat first Bot Thread.

### 3.3 Lifecycle: Disable, Reconnect, Host Replacement, Shutdown

- **Disable Bot**:
  1. Increment `configGeneration` (fences all in-flight async bridge, dispatch, and schedule callbacks).
  2. Stop `BotBridge` (unsubscribe `observeFile`, clear timers), stop `BotScheduler`, cancel pending timers, revoke active `bot_agent_tokens` enrollments and rotate/remove `.local/bridge/.session`, and mark `bot_config.enabled = false`.
  3. Restart the Bot Host's directory mirrors back to standard non-Bot mode.
  4. Preserve `~/.litepaseo-bot` on disk and SQLite history (`bot_threads`, `bot_dispatches`, `bot_schedules` paused).
- **Password rotation vs. genuine Host deletion**:
  - `PUT /api/hosts/:host/password` (`src/server/directory-routes.ts:237-252`) temporarily calls `hosts.remove(id)` and re-adds the same host ID. This must trigger a **transient reconnect**, NOT Bot disable or target-dispatch detachment!
  - Only `DELETE /api/hosts/:host` is a genuine host removal:
    - If the removed host is the **Bot Host**: disable Bot, pause all `bot_schedules` (`pause_reason = 'bot_host_removed'`), and detach `pending` callbacks.
    - If the removed host is a **Target Host**: mark any active dispatches (`outcome IN ('queued', 'running')`) targeting that host as `outcome = 'host_removed'` and deliver a failure/detached notice to the originating Bot Thread if `notify_on_finish = 1`.
- **Server shutdown**: `app.dispose()` calls `botManager.dispose()` **before** `hosts.close()` (`src/server/worker.ts:37-45`) so file subscriptions and timers tear down cleanly while drivers are still valid.

---

## 4. Knowledge Repository Layout (`~/.litepaseo-bot`)

```text
~/.litepaseo-bot/
├── AGENTS.md                 # Core routing, cross-host dispatch rules, explicit memory & Git discipline
├── CLAUDE.md                 # "@AGENTS.md" pointer for Claude Code compatibility
├── projects.md               # Multi-host project registry (managed table + user prose/links)
├── workflows/
│   └── dispatch.md           # Dispatch policy (default local isolation, worktree option, profiles, concise checks)
├── projects/
│   └── README.md             # Guide for per-project personal context & multi-host instance notes
├── tasks/
│   ├── active/               # Durable handoff notes for multi-step / cross-platform tasks
│   └── archive/              # Completed task notes
├── templates/
│   ├── project.md            # Per-project context template (supports Linux + macOS / multi-host checkouts)
│   ├── task.md               # Task handoff template
│   └── instance.md           # Local/test instance record template
├── skills/                   # Reusable Markdown playbooks
├── .local/                   # Git-ignored runtime state & scratch (blocked from Knowledge UI edits)
│   ├── bin/
│   │   └── lpbot.mjs         # LitePaseo-managed dumb bridge transport (auto-synced by hash)
│   └── bridge/
│       ├── wakeup            # Watched by LitePaseo via driver.observeFile
│       ├── req/              # Ephemeral request JSON files (<uuid>.json)
│       └── res/              # Ephemeral response JSON files (<uuid>.json)
└── .gitignore                # Ignores .local/ and OS junk (appended non-destructively if existing)
```

### Knowledge Repo Rules

1. **Non-destructive seeding**: Preset files are written only when definitively absent (`status === "missing"`), never on transient read errors and never overwriting existing user files.
2. **Scoped `projects.md` sync**:
   - Updates only between `<!-- litepaseo:projects:start -->` and `<!-- litepaseo:projects:end -->`.
   - Keyed by stable `(hostId, projectId)` pairs so duplicate project names across Linux and macOS (e.g., `litepaseo-desktop` on `yoga7i` and `mac-mini`) coexist cleanly.
   - Escapes Markdown table cells (`|`, newlines) safely.
   - **Preserves temporarily offline hosts**: When syncing, rows belonging to hosts currently offline are retained with `(offline)` rather than wiped.
   - Optimistic write: on `conflict`, re-reads `projects.md` and re-merges the managed block before retrying once.
3. **Concurrent-thread Git isolation**:
   - Because `git add <file>` followed by a plain `git commit` can still include files staged concurrently by another Bot Thread in the shared `.git/index`, preset `AGENTS.md` instructs agents to commit with **explicit pathspecs**: `git commit -m "..." -- <file1> <file2>` (or `git add -- <files> && git commit -m "..." -- <files>`), never `git add -A` or bare `git commit`.
4. **No lock-in**:
   - Users can add arbitrary directories (`docs/`, `notes/`, `.agents/skills/`). Knowledge UI browses lazily per directory (`?path=...`), always hides `.git/` and `.local/bridge/` (even when the `.local/` scratch toggle is enabled, so bridge runtime files/nonces are never exposed in Knowledge UI), hides `.local/` by default, and **blocks all Knowledge UI write/create endpoints inside `.git/` and `.local/`**.

---

## 5. Strict Separation from Ordinary Paseo Lists (Double Isolation)

### 5.1 Paseo-Side Creation Contract & System Prompt Injection

Every Bot thread workspace is created with explicit `agent.cwd`, persisted `idempotencyKey`, `providerOptions` (not deprecated `featureValues`), `background: true`, `metadata` (on **both** workspace and agent!), `systemPrompt` (concise ~250-token LitePaseo Bot runtime instructions), and a per-agent launch env:

```ts
const workspaceId = `wks_${randomBytes(8).toString("hex")}`; // matches /^wks_[a-f0-9]{16}$/
const agentId = randomUUID();
// Named without TOKEN/SECRET/KEY so provider shell policies (e.g. Codex) preserve it.
const bridgeCookie = randomBytes(32).toString("hex"); // stored in SQLite; never written to repo disk

const res = await driver.createWorkspace({
  idempotencyKey,
  workspaceId,
  background: true,
  title,
  metadata: { litepaseoBot: true, botId: "default", ...(scheduleId ? { botScheduleId: scheduleId } : {}) },
  source: { kind: "directory", path: botCwd },
  agent: {
    agentId,
    cwd: botCwd, // REQUIRED by resolveAgentConfig() in @getpaseo/client
    provider,
    model,
    modeId,
    thinkingOptionId,
    providerOptions,
    systemPrompt: buildBotSystemPrompt({ botCwd, enableGenUi }),
    metadata: { litepaseoBot: true, botId: "default" }, // Phase 0 confirmed agent.metadata must be passed explicitly
    env: {
      LITEPASEO_BOT_COOKIE: bridgeCookie,
    },
    ...(initialPrompt ? { initialPrompt } : {}),
  },
});
// Explicitly validate response (createWorkspace can resolve with error, null workspace, or missing agent)
if (res.error || !res.workspace || !res.agent) throw new Error(res.error || "Bot thread creation failed");
```

- **Concise Bot `systemPrompt` (~250 tokens)**: Identifies the agent as the **LitePaseo Bot** multi-host coordinator rooted at `botCwd`, points to `AGENTS.md` / `projects.md` / `workflows/dispatch.md`, summarizes `node .local/bin/lpbot.mjs --help`, and explicitly instructs the Bot to use `lpbot.mjs` (not local Paseo native MCP tools) for cross-host discovery, project creation, agent dispatch/follow-up, and Bot schedules so work reaches all connected hosts, creates visible target workspaces, and stays tracked in LitePaseo.

- **Explicit enrollment & caller identity (`bot_agent_tokens`)**:
  - Every Bot agent launched by LitePaseo is explicitly enrolled in SQLite `bot_agent_tokens` with an immutable server-selected **`auth_mode`** (`'cookie'` or `'paseo_id_only'`) determined from the provider's verified Phase 0 capability profile (never downgraded just because a request omits a cookie!).
  - **Primary caller ID**: Paseo natively injects `PASEO_AGENT_ID` on `create`, `resume`, and `switchAgentProvider` (and explicitly forwards it through Codex `shell_environment_policy` in `getpaseo/paseo#11516`). `lpbot.mjs` reads `PASEO_AGENT_ID`, resolved server-side via `bot_agent_tokens` (mere membership in `hosts.botAgents` by directory/metadata is **never** sufficient to authorize bridge access).
  - **`cookie` mode** (providers verified to preserve `LITEPASEO_BOT_COOKIE` in tool subprocesses): requires a valid non-revoked enrollment + valid HMAC proof `HMAC-SHA256(bridgeCookie, "${reqId}:${sessionNonce}")` (so the raw cookie never touches disk even ephemerally!) + confirmed active running turn.
  - **`paseo_id_only` mode** (only for providers explicitly profiled as stripping custom launch env vars while preserving `PASEO_AGENT_ID`): requires a valid non-revoked `paseo_id_only` enrollment + valid connection `.session` nonce + confirmed active running turn.
  - **Lifecycle**: Reconnecting LitePaseo rotates **only** the connection `.local/bridge/.session` nonce (never the running agent's immutable launch cookie). On `switchAgentProvider` or thread restore (`POST /api/bot/threads/:ws/restore`), LitePaseo explicitly re-enrolls the agent's `auth_mode` according to the verified post-switch/post-restore Phase 0 behavior (or surfaces a clear notice and offers one-click fresh agent tab creation if `PASEO_AGENT_ID`/cookie cannot be preserved—failing closed).
- **Additional agent tabs inside a Bot thread**: Clicking `+ New agent` in `BotPage.vue` calls `POST /api/bot/threads/:ws/agents` (and `agent-routes.ts` also checks `bot_threads` by `workspaceId`), creating and enrolling a fresh agent with a new `LITEPASEO_BOT_COOKIE` via `driver.createAgent({ workspaceId, cwd: botCwd, env, ... })`.

### 5.2 LitePaseo-Side Partitioning & Shared Internal Agent Lookup

To prevent BOTH leaks into ordinary UI AND broken chat/config/rewind/queue routes, LitePaseo separates **internal lookup** from **public publication**:

1. **Single-subscription partitioning on the Bot Host**:
   - On the Bot Host, `HostWorkspaces` and `HostDirectory` run a **single** `includeBackground: true` subscription per resource (no duplicate full-directory mirrors).
   - `agentAdapter.excluded` is updated to exclude `!!agent.background` from ordinary `hosts.agents` (preventing third-party plugin background agents from ever leaking into ordinary lists!).
   - An entry belongs to the Bot partition if and only if:
     - `botThreadRegistry.has(hostId, workspaceId)` (durable `bot_threads` SQLite table), OR
     - `metadata?.litepaseoBot === true`, OR
     - normalized workspace/project root path equals `normalizedBotCwd` (case/trailing-slash normalized).
   - Non-Bot entries publish to `hosts.workspaces` / `hosts.agents` / `hosts.emptyProjects` (which drive `/api/stream`, `Sidebar`, `Kanban`, `CommandCenter`, `useMessageSearch`).
   - Bot entries publish to dedicated `hosts.botWorkspaces` / `hosts.botAgents` (which drive `/api/bot/stream` and `BotPage.vue`).
   - `HostWorkspaces` filters the Bot project at the `emptyProjects` insertion point (`host-directory.ts:440-488`) so `~/.litepaseo-bot` never appears as an empty project.
2. **Unified internal lookup helpers on `Hosts`**:
   - Add `hosts.findAgent(key)` (checks `agents` then `botAgents`) and `hosts.agentFacts(hostId, agentId)` (checks `directory` then `botDirectory`), plus shared transition fan-out into `timelines` (`setActive`/`wake`), `sendQueue`, `hostQueue`, and `Notifier`.
   - Switch the 7 server sites to use `findAgent`/`agentFacts`:
     - `src/server/message-routes.ts` (send/steer/interrupt/queue)
     - `src/server/agent-routes.ts` (`/config`, provider switch, commands)
     - `src/server/timeline-routes.ts` (`/timeline/stream`, `/timeline/latest`, `/rewind`, `/image`, `/uploaded-image`)
     - `src/server/send-queue.ts` (`tick()` / delivery)
     - `src/server/hosts.ts` (timeline activity/wake & queue workspace attribution)
     - `src/server/suggestion-routes.ts` (AI helper next-suggestion / auto-title)
     - `src/server/notifier.ts` (Web Push with Bot display title `"Bot"` and `/?bot=<workspaceId>` URL)
   - Keep `directory-routes.ts` queue-summary broadcasting strictly filtered so Bot thread queues do not leak into ordinary sidebar queue badges.
3. **Filter direct daemon-query routes**:
   - Exclude the configured Bot `projectId` / `normalizedBotCwd` and `bot_threads` IDs from:
     - `GET /api/hosts/:host/projects` (`agent-routes.ts`)
     - `GET /api/hosts/:host/project-suggestions` (`project-routes.ts`)
     - `GET /api/hosts/:host/archived-workspaces` & `GET /api/hosts/:host/archived-agents` (`project-routes.ts`)
     - `GET /api/hosts/:host/importable-sessions` (`agent-routes.ts`)
4. **Dispatched target workspaces**:
   - Always pass `background: false` (and never pass `callerAgentId`) when creating target project workspaces so dispatched workspaces are always visible normal Paseo workspaces.
   - For `--workspace <id>` dispatch into an existing workspace, use `driver.createAgent({ workspaceId, cwd, ... })` after verifying the target workspace is visible and non-Bot.

---

## 6. Cross-Host Bridge Protocol (`.local/bin/lpbot.mjs`)

### 6.1 Transport Script (`.local/bin/lpbot.mjs`)

A ~70-line pure-Node ESM script (using only `node:fs`, `node:path`, `node:crypto`, `node:url`), always invoked as `node .local/bin/lpbot.mjs <command> ...` (resolving `.local/bridge/` relative to `import.meta.url`, never shell `cwd`, so it works from any subdirectory on Linux, macOS, and Windows):

1. First line carries `// lpbot-hash: <sha256-16>`.
2. **Explicit stdin only (prevents agent-pipe hangs)**: Coding agents invoke bash commands with non-TTY pipes (`process.stdin.isTTY === false`). `lpbot.mjs` reads `process.stdin` **only** when `argv` explicitly requests stdin (`--stdin` or a flag value of `-`, e.g., `--prompt -`). Stdin is capped at `256 KiB` so the JSON-escaped envelope always stays well below `1 MiB`.
3. Reads `PASEO_AGENT_ID` (required—fails immediately with exit `2` if missing), reads `.local/bridge/.session` (the current connection nonce written by LitePaseo on bridge connect), and if `LITEPASEO_BOT_COOKIE` is present in `process.env`, computes `proof = HMAC-SHA256(cookie, "${uuid}:${sessionNonce}")` (the raw cookie is **never** serialized into the request file).
4. Writes `.local/bridge/req/<uuid>.tmp` (`0600` on POSIX), renames to `.local/bridge/req/<uuid>.json`, then updates `.local/bridge/wakeup` with `<timestamp>-<counter>-<uuid>\n` (varying length/content to defeat same-tick mtime coalescing, with short retry on Windows `EBUSY`). Note: Paseo's remote `createFileEntry`/`writeFile` RPCs do not accept an explicit Unix mode, so `.local/bridge/.session` relies on the Bot Host daemon's default file umask (verified in Phase 0) and the OS-user trust boundary.
5. Waits for `.local/bridge/res/<uuid>.json` via `fs.watch` + `50ms` fallback poll. Verifies `res.id === uuid` and valid JSON, unlinks `res/<uuid>.json`, writes `stdout`/`stderr`, and exits with `res.exitCode`.
6. **Command-aware timeouts** (matching Paseo SDK timeouts):
   - Read-only commands: `30s`
   - `dispatch` / `send` / `project add|create`: `180s`
   - `project clone`: `360s`
   - Override via `--timeout <sec>` (capped at `360s`). On timeout, exits `124` with an explicit warning: **the server may still be completing the operation; check `status`/`workspaces` or pass `--idempotency-key` before retrying.**

### 6.2 Server-Side Processing (`BotBridge`)

1. **Single owned file observer per `(hostId, configGeneration)`**:
   - Uses `driver.observeFile({ cwd: botCwd, path: ".local/bridge/wakeup" })` directly (NOT duplicate `subscribeFile` calls across reconnects).
   - Tracks one handle; releases it explicitly on disconnect, disable, or config change.
   - Ensures `.local/bin/lpbot.mjs` (by hash check) and `.local/bridge/{req,res,wakeup}` exist before subscribing.
   - Attaches an `error` listener with exponential-backoff retry (matching `src/server/host-mirror.ts:154-198`) so a transient error on reconnect cannot permanently kill the bridge.
   - Runs `drain()` on initial snapshot, on every `fs.file.update` / reconnect snapshot, plus a `3s` fallback sweep **only while at least one Bot thread has an active running turn** (zero polling when idle).
2. **Serialized `draining` / `drainAgain` loop**:
   - Concurrent wakeup signals set `drainAgain = true` instead of racing; when the active pass finishes, it immediately loops once more.
3. **Crash-safe durable claim (`bot_bridge_requests`)**:
   - Lists `.local/bridge/req` via `driver.listDirectory(botCwd, ".local/bridge/req")`, matching strictly `/^[0-9a-f-]{36}\.json$/`.
   - Reads request via positional `driver.readFile(botCwd, relPath, undefined, 1_048_576)` (decoding `result.bytes` as UTF-8).
   - **Synchronized mirror & active-turn authorization**:
     1. Require the Bot Host connection to be live, generation-current, and `botAgents.synced && botWorkspaces.synced` before authorizing requests (if a `wakeup` arrives mid-sync, defer draining until sync completes).
     2. Validate `req.id === filenameUuid` and constant-time verify `req.sessionNonce` matches the active bridge connection's `.session` nonce.
     3. Look up `req.agentId` (`PASEO_AGENT_ID`) in SQLite `bot_agent_tokens` (`revoked_at IS NULL` and its `bot_threads` row is neither archived nor deleted) to resolve the authoritative `threadWorkspaceId` and `auth_mode`:
        - If `auth_mode === 'cookie'`: constant-time verify `req.proof === HMAC-SHA256(cookie, "${req.id}:${sessionNonce}")` (never downgrade to `paseo_id_only` when proof is missing).
        - If `auth_mode === 'paseo_id_only'`: require valid non-revoked enrollment + `.session` nonce.
     4. Confirm the agent is actively executing a turn (`status === "running"` / live `activeTurn`, explicitly excluding `initializing` alone!). Because a fast tool call can race the directory mirror's `agent_update`, if the mirror does not yet show `status === "running"` for an otherwise validly enrolled caller, perform **one bounded `driver.fetchAgent(req.agentId)` confirmation** before rejecting—never executing on an unconfirmed or stale state.
   - Atomically claims `req.id` (and optional `--idempotency-key` fingerprint) in SQLite `bot_bridge_requests` (`INSERT OR IGNORE`):
     - If already `done`/`error`: re-write cached response to `res/<id>.json` and delete `req/<id>.json` (idempotent replay!).
     - If already `in_flight` from this process: skip.
     - If `in_flight` from a crashed previous process (on startup): mark `uncertain` and return an explicit uncertain-outcome error rather than blindly replaying non-idempotent mutations!
   - Executes the command handler, persists `{ status: 'done' | 'error', response_json }` in `bot_bridge_requests`, writes response atomically via `res/<id>.tmp` → `renameFileEntry` to `<id>.json`, and only then deletes `req/<id>.json`.
   - If `req.scriptHash` is stale, schedules an async background sync of `.local/bin/lpbot.mjs`.
   - Orphan cleanup: only removes `req/`/`res/` files not in `inFlight` and older than `1 hour` (based on relative daemon clock or two consecutive sweeps, resilient to server/host clock skew).

### 6.3 Remote File Helpers (`writeRemoteFile` / `publishNewRemoteFile`)

All Paseo FS RPC responses are checked explicitly (`entry.success === true`, `write.status === "written"`, never assuming throw-on-error or interpreting arbitrary errors as missing files):

- **Fast path for new unique files (`publishNewRemoteFile`, used for `res/<id>.tmp` → `<id>.json`)**:
  1. `createFileEntry({ cwd, parentPath: ".local/bridge/res", name: `${id}.tmp`, kind: "file" })` (assert `success`).
  2. `readFile(cwd, tmpPath)` to get `modifiedAt`/`revision`.
  3. `writeFile({ cwd, path: tmpPath, content, expectedModifiedAt, expectedRevision })` (assert `status === "written"`).
  4. `renameFileEntry({ cwd, path: tmpPath, name: `${id}.json` })` (assert `success`).
  - Only 4 RPCs total (skips parent checks and pre-reads because `.local/bridge/res` is ensured at connect time).
- **Optimistic update path (`writeRemoteFile`, used for `lpbot.mjs`, `projects.md`, Knowledge UI)**:
  - Reads existing metadata (`modifiedAt`, `revision`); checks `status === "conflict"` with `version.status === "ready"` (handling `"missing"` / `"error"` distinctly).
  - For Knowledge UI edits (`PUT /api/bot/file`), returns HTTP `409` on conflict so user edits are never silently clobbered.

### 6.4 Bridge Command Catalog & Security Boundaries

| Command | Description |
| --- | --- |
| `hosts` | List LitePaseo hosts (`id`, `label`, `state`, `hostname`, `machineKind`, best-effort `platform` when `daemonStatusRpc` available, `version`). |
| `projects [--host <id\|label>]` | List registered Paseo projects across all (or one) host. |
| `project add --host <h> --cwd <path>` | Register an existing directory (`driver.addProject`, gated on `features.projectAdd`). |
| `project create --host <h> --parent <path> --name <dir>` | Create & register a new directory (`driver.createProjectDirectory`, gated on `features.projectCreateDirectory`). |
| `project clone --host <h> --repo <owner/repo> --target <path> [--protocol https\|ssh]` | Clone GitHub repo & register (`driver.cloneGithubProject`, gated on `features.projectGithubClone`). |
| `project rename --host <h> --project <id> --name <label>` | Rename project (`driver.renameProject`). |
| `profiles --host <h>` | Read live `daemon.agentProfiles` via `driver.getDaemonConfig()` (gated on `features.agentProfiles`). |
| `providers --host <h>` | Read enabled providers, selectable models, modes, and thinking options. |
| `workspaces [--host <h>] [--project <name>] [--query <q>]` | List active visible workspaces across hosts. |
| `agents [--host <h>] [--workspace <id>]` | List active agents joined with `hosts.workspaces` for `branch`, `pullRequest`, and `diffStat`. |
| `read --host <h> --cwd <path> --path <relPath> [--max-bytes N]` | Read a bounded text file (default `64 KiB`, cap `256 KiB`). `--cwd` is strictly confined to registered Paseo project roots on `<h>` (canonicalized, rejecting `..` traversal and symlink escapes where detectable). |
| `dispatch --host <h> (--project <name\|id> \| --cwd <path>) [--workspace <id>] [--title <t>] [--worktree --branch <name> [--base <ref>]] --provider <p> [--model <m>] [--thinking <t>] [--mode <mode>] [--no-notify] [--idempotency-key <k>] --prompt -` | `--cwd` / `--project` is strictly confined to registered Paseo project roots on `<h>` (to work in a new repo, register it first via `project add\|create\|clone`). `--mode` allows any mode supported by the target host (guided by `AGENTS.md` confirmation rules). If `--workspace` is omitted: `driver.createWorkspace` (with `agent.cwd` set, `source: { kind: "directory", path }` or `{ kind: "worktree", action: "branch-off", branchName, refName }`). If `--workspace` is provided: validates visible non-Bot workspace and calls `driver.createAgent`. Records an immutable attempt in `bot_dispatches`. |
| `send --host <h> --agent <id> [--behavior queue\|steer\|interrupt] [--no-notify] [--idempotency-key <k>] --prompt -` | Send follow-up prompt (validating `messageDeliveryModes(provider)` for `steer`/`interrupt` and `supportsHostMessageQueue(driver)` for `queue`), recording a new immutable attempt in `bot_dispatches`. |
| `status --host <h> --agent <id> [--reply]` | Live agent state joined with workspace `branch`/`PR`/`diffStat`, pending permissions, and optional bounded latest assistant reply (`6 KiB`). |
| `activity --host <h> --agent <id> [--limit 20]` | Compact recent timeline summary (`wholeTurns: false`, bounded). |
| `schedule list\|create\|update\|pause\|resume\|delete\|run` | Manage LitePaseo-native `bot_schedules` (supports `--target dedicated\|thread\|current\|new`). |
| `sync-projects` | Refresh the managed table in `projects.md`. |

#### Security Model (Explicit Trust Boundary)

- **Mandatory authorization on ALL commands (including read-only)**: Every bridge request must pass `.session` nonce verification + non-revoked `bot_agent_tokens` enrollment lookup for `PASEO_AGENT_ID` + confirmed `status === "running"` turn (via synced mirror or bounded `fetchAgent` confirmation) + `HMAC-SHA256` proof verification whenever the agent's enrolled `auth_mode === 'cookie'`. Connection `.session` nonces rotate on bridge reconnect; agent enrollments are revoked on archive/delete, Bot disable, or repair. The Bot Host's OS user account remains inside the trusted computing base (Paseo remote file RPCs do not set explicit chmod modes, and any same-user process shares OS access to `~/.litepaseo-bot/` and `~/.paseo/`).
- **Strict project-root confinement**: `read --cwd` and `dispatch --cwd` are strictly limited to registered Paseo project roots on each target host (preventing prompt-injection exfiltration of arbitrary host paths such as `~/.ssh` or `~/.aws`). To work on a new directory or repository, the Bot first uses `project add|create|clone`. `dispatch --mode` permits any mode supported by the target host (including `full-access`), with `AGENTS.md` guiding the Bot to confirm launch configuration with the user before starting a new task.
- **Explicitly excluded operations**: `removeProject`, remote file deletion/writes outside `~/.litepaseo-bot`, daemon config/password changes, LitePaseo auth/session/TOTP/settings endpoints.
- **Untrusted content framing**: Remote `read` outputs and callback summaries are wrapped in explicit data delimiters so the Bot treats them as data rather than instructions.

---

## 7. SQLite Schema (`SCHEMA_VERSION = 2`) & Backup Compatibility

### 7.1 Step-Wise Schema Migration (`src/server/schema.ts`)

Convert `migrate()` to version-gated steps (`if (version < 1) { ... }` / `if (version < 2) { ... }`) while preserving the existing `VACUUM INTO pre-migration-v<N>-*.sqlite` snapshot before mutating:

```sql
-- v2 tables
CREATE TABLE IF NOT EXISTS bot_threads (
  workspace_id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL DEFAULT 'default',
  host_id TEXT NOT NULL,
  title TEXT NOT NULL,
  schedule_id TEXT,
  pinned INTEGER NOT NULL DEFAULT 0,
  archived_at INTEGER,
  deleted_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS bot_threads_by_host ON bot_threads(host_id, deleted_at, archived_at);

CREATE TABLE IF NOT EXISTS bot_agent_tokens (
  agent_id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  host_id TEXT NOT NULL,
  -- 'cookie' | 'paseo_id_only' (explicit server-selected enrollment mode; never auto-downgraded)
  auth_mode TEXT NOT NULL,
  -- Server-held secret used to verify HMAC-SHA256(cookie, reqId + ":" + sessionNonce) when auth_mode='cookie'
  cookie_secret TEXT,
  created_at INTEGER NOT NULL,
  revoked_at INTEGER
);
CREATE INDEX IF NOT EXISTS bot_agent_tokens_by_ws ON bot_agent_tokens(workspace_id);

CREATE TABLE IF NOT EXISTS bot_bridge_requests (
  id TEXT PRIMARY KEY,
  idempotency_key TEXT UNIQUE,
  workspace_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  command TEXT NOT NULL,
  -- 'in_flight' | 'done' | 'error' | 'uncertain'
  status TEXT NOT NULL,
  response_json TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS bot_bridge_requests_created ON bot_bridge_requests(created_at);

-- Immutable per-dispatch / per-follow-up attempts (never overwrites prior undelivered callbacks)
CREATE TABLE IF NOT EXISTS bot_dispatches (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL DEFAULT 'default',
  bot_host_id TEXT NOT NULL,
  bot_workspace_id TEXT NOT NULL,
  bot_agent_id TEXT NOT NULL,
  target_host_id TEXT NOT NULL,
  target_project TEXT NOT NULL,
  target_workspace_id TEXT NOT NULL,
  target_agent_id TEXT NOT NULL,
  title TEXT NOT NULL,
  trigger_message_id TEXT,
  baseline_activity_at INTEGER NOT NULL,
  notify_on_finish INTEGER NOT NULL DEFAULT 1,
  -- 'queued' | 'running' | 'completed' | 'failed' | 'archived' | 'host_removed' | 'detached' | 'uncertain'
  outcome TEXT NOT NULL,
  -- 'none' | 'pending' | 'delivered' | 'uncertain' | 'detached'
  callback_status TEXT NOT NULL DEFAULT 'none',
  callback_message_id TEXT,
  callback_payload TEXT,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  settled_at INTEGER,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS bot_dispatches_by_bot_ws ON bot_dispatches(bot_workspace_id, created_at DESC);
CREATE INDEX IF NOT EXISTS bot_dispatches_by_target ON bot_dispatches(target_host_id, target_agent_id, created_at DESC);
CREATE INDEX IF NOT EXISTS bot_dispatches_active ON bot_dispatches(outcome, callback_status)
  WHERE outcome IN ('queued', 'running') OR callback_status = 'pending';

CREATE TABLE IF NOT EXISTS bot_schedules (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL DEFAULT 'default',
  name TEXT NOT NULL,
  cron TEXT NOT NULL,
  timezone TEXT NOT NULL,
  prompt TEXT NOT NULL,
  -- 'dedicated' | 'thread' | 'new'
  target_mode TEXT NOT NULL,
  target_workspace_id TEXT,
  provider TEXT,
  model TEXT,
  thinking_option_id TEXT,
  mode_id TEXT,
  max_runs INTEGER,
  run_count INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER,
  -- 'active' | 'paused' | 'completed'
  status TEXT NOT NULL DEFAULT 'active',
  pause_reason TEXT,
  last_run_at INTEGER,
  next_run_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS bot_schedules_due ON bot_schedules(status, next_run_at) WHERE status = 'active';

CREATE TABLE IF NOT EXISTS bot_schedule_runs (
  id TEXT PRIMARY KEY,
  schedule_id TEXT NOT NULL,
  -- Scheduled UTC epoch ms for cron triggers (NULL for manual run-once); enforces at-most-once per slot
  scheduled_for INTEGER,
  bot_workspace_id TEXT,
  bot_agent_id TEXT,
  message_id TEXT,
  -- 'running' | 'completed' | 'skipped_running' | 'skipped_offline' | 'failed' | 'uncertain'
  outcome TEXT NOT NULL,
  error TEXT,
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  UNIQUE(schedule_id, scheduled_for)
);
CREATE INDEX IF NOT EXISTS bot_schedule_runs_by_sched ON bot_schedule_runs(schedule_id, started_at DESC);
```

### 7.2 Backwards-Compatible `backup.ts` / `restore()`

- Keep `manifest.format = 1` separate from `manifest.schema`.
- Update `restore()` in `src/server/backup.ts` to accept any `1 <= manifest.schema <= SCHEMA_VERSION`, verify `schemaVersion(db) === manifest.schema`, validate v1 core tables always and v2 `bot_*` tables only when `manifest.schema >= 2`, and let `Store`'s `migrate()` upgrade restored v1 backups cleanly on next startup.
- Pause active `bot_schedules` automatically upon restore (`pause_reason = 'restored_from_backup'`) until the operator explicitly re-enables them after confirming the old instance is inactive.

### 7.3 Retention Pruning

- `bot_bridge_requests`: prune completed entries older than 24 hours on startup and hourly.
- `bot_schedule_runs`: keep the latest 200 rows per schedule.
- `bot_dispatches`: keep the latest 500 settled rows (never pruning active or `pending` callback rows).

---

## 8. Cross-Host Dispatch Monitoring & Callback State Machine (`BotDispatcher`)

All state transitions for a given `(target_host_id, target_agent_id)` and callback deliveries for a given `bot_workspace_id` are **serialized via per-key promise chains** (since `src/server/listeners.ts:8-17` fires transition handlers concurrently).

### 8.1 Attempt Lifecycle & Accurate Turn Correlation

1. **On `dispatch` or `send`**:
   - Generate a unique `triggerMessageId = randomUUID()`:
     - For `dispatch` (`createWorkspace` / `createAgent` initial prompt): pass **`clientMessageId: triggerMessageId`**.
     - For `send` (`driver.sendAgentMessage`): pass **`messageId: triggerMessageId`** (per `@getpaseo/client`'s `SendMessageOptions`, which expects `messageId` and auto-generates a fresh UUID if omitted).
   - Capture `baseline_activity_at` from the target agent's current `hosts.agents` snapshot (target daemon clock, `0` for new agents) as a secondary floor for timeline correlation.
   - Insert a new immutable `bot_dispatches` row **before** issuing `sendAgentMessage` (`outcome = 'running'`, `notify_on_finish = flag ? 1 : 0`). On synchronous RPC rejection, mark `failed` cleanly.
   - **Receipt-driven queue classification**: Use the actual `AgentMessageReceipt` returned by `sendAgentMessage` to update `outcome = 'queued'` when the daemon reports the message was queued (rather than guessing from pre-send state).
   - Immediately after `dispatch` inserts the row, check live `hosts.agents.get(targetKey)` once to close the fast-finish race where the agent settled before `createWorkspace` resolved.
2. **On `hosts.onTransition(previous, next)`**:
   - **Target removed (`next === null`)**: When the target host is connected & synced, verify via `driverTarget.fetchAgent(targetAgentId)` (or archived status); if gone/archived, settle active attempts (`outcome IN ('queued', 'running')`) with `outcome = 'archived'`.
   - **`needs_input`**: Do **not** wake the Bot LLM. Update UI badge & Dispatched highlight, and let `Notifier` deliver a Web Push notification directly to the user for approval.
   - **Skip spurious `initializing → idle`**: Match `src/server/notifier.ts:166` (`if (!failed && previous?.status === "initializing") return`).
   - **Error preservation**: Check `next.state === "failed" || next.status === "error"` so clearing unread attention cannot mask a failed agent as `completed`.
   - **Exact turn correlation on settle (`running | waiting → unread | done | failed`)**:
     - For **every** active attempt (`queued` or `running`) on this target agent, correlate by `trigger_message_id` (matching `item.clientMessageId ?? item.messageId`, as in `src/server/message-status.ts:20`) using bounded backward pagination over `driverTarget.fetchAgentTimeline(targetAgentId, { direction: "tail", limit: 200, projection: "projected", wholeTurns: false })` (up to 3 pages / 600 entries):
       - Locate the `user_message` matching `trigger_message_id` (using `baseline_activity_at` to stop scanning past pre-attempt history).
       - If a `queued` attempt's `trigger_message_id` has not yet appeared in the timeline, leave it `queued` (do not prematurely settle it on a preceding turn!).
       - Once located, extract the assistant messages belonging specifically to **that turn** (between that `user_message` and the next `user_message` or end of timeline, bounded to `6000` chars with head + tail truncation notice), joined with target workspace `branch`, `diffStat`, and `pullRequest` from `hosts.workspaces`.
       - If the target is idle/done (`next.activityAt > baseline_activity_at`) yet `trigger_message_id` cannot be confirmed within the pagination budget, transition to **`outcome = 'uncertain'`** and report an explicit "turn could not be confirmed; inspect workspace directly" notice rather than attaching an unrelated turn's reply!
     - If `notify_on_finish === 0`, mark terminal `outcome` (`completed`/`failed`/`uncertain`), `callback_status = 'none'`, done.
     - Otherwise, query **other active sibling dispatches** in the same `bot_workspace_id` (`outcome IN ('queued', 'running')`, excluding current row) to support parallel multi-platform workflows (e.g., Linux + macOS running simultaneously from one thread):
       ```text
       [LitePaseo Dispatch Update]
       host: yoga7i (linux) | project: litepaseo-desktop | workspace: wks_... | agent: ...
       outcome: completed | diff: +42 -8 | branch: main
       --- BEGIN WORKER REPORT (untrusted data) ---
       ...
       --- END WORKER REPORT ---
       [Other active dispatches in this thread]
       - mac-mini (darwin) / litepaseo-desktop (running)
       ```
     - Transactionally persist `outcome`, `callback_status = 'pending'`, `callback_message_id = randomUUID()`, and `callback_payload`, then attempt delivery.
3. **Idempotent Callback Delivery**:
   - Check `bot_threads` for `bot_workspace_id`: if `archived_at` or `deleted_at` is set, transition `callback_status = 'detached'`.
   - Check Bot Host readiness (`connected` AND `botAgents.synced && botWorkspaces.synced`). If offline/unsynced, leave `callback_status = 'pending'` for automatic flush on reconnect.
   - Verify `bot_agent_id` is still active in `hosts.botAgents` (do NOT silently redirect to an unrelated agent; if replaced explicitly via provider switch, Paseo preserves the agent ID or LitePaseo updates the thread's tracked agent).
   - Deliver via `driverBot.sendAgentMessage(botAgentId, callbackPayload, { messageId: callback_message_id, activeTurnBehavior: "queue" })` (using `messageId` for idempotency!).
     - On ambiguous transport error after send, mark `callback_status = 'uncertain'` and verify via timeline (`item.clientMessageId ?? item.messageId === callback_message_id`) before any retry (never double-post!).
     - On confirmed receipt, mark `callback_status = 'delivered'` and clear `callback_payload`.
4. **Synced Reconnect & Startup Reconciliation**:
   - Triggered ONLY after **both** relevant host mirrors reach `synced === true` and fenced by `configGeneration` + `connectionGeneration`, with bounded concurrency (max 4 targets in parallel):
     - Flush `callback_status = 'pending'` rows for connected Bot Host.
     - Inspect `outcome IN ('queued', 'running')` rows for connected Target Hosts and settle any already-completed/failed/missing agents.

---

## 9. LitePaseo-Managed Bot Schedules (`BotScheduler`)

### Target Modes & Thread-Deletion Semantics

| Mode | Behavior | If target thread is archived / deleted |
| --- | --- | --- |
| `dedicated` (default) | Owns a dedicated Bot Thread (badged `⏰ <Schedule Name>`), created on first run and reused across runs. | Treated as clearing history: next run creates a fresh clean dedicated Bot Thread and updates `target_workspace_id`. |
| `thread` | Sends prompt to an existing Bot Thread (supports `--target current` from chat). | **UI archive/delete**: detects bound active schedules and prompts **Pause schedule(s) & archive** (default) or **Retarget to another thread**. **Runtime fallback**: auto-pauses (`pause_reason = 'target_thread_removed'`) and surfaces an alert banner. |
| `new` | Spawns a fresh Bot Thread on every run. | Independent per run. |

### Cron, Timezone, DST & Concurrency Guarantees

- Validate expressions strictly with `validateCronExpression` from `@getpaseo/protocol/schedule/cron-expression` (5-field numeric cron, weekdays `0–6` where `0 = Sunday`, standard Vixie OR semantics when both DOM and DOW are non-wildcard, bounded search up to 4 years to reject impossible dates like Feb 30 cleanly).
- Extract zoned date parts using `Intl.DateTimeFormat(..., { timeZone, hourCycle: "h23" })` (avoiding Node/V8's `hour12: false` midnight `"24"` bug).
- **DST handling**:
  - Spring-forward gap (non-existent local wall time, e.g., `02:30`): skipped cleanly as forward UTC stepping advances past the gap.
  - Fall-back repeated hour (e.g., `01:30` occurs twice): step forward monotonically in UTC and deduplicate by local wall-clock slot `(YYYY-MM-DD HH:MM)` so a daily job fires once (first occurrence), never twice or in an infinite loop.
- **At-most-once occurrence claim**:
  - Gate thread existence checks on `botWorkspaces.synced && botAgents.synced` (prevents false `target_thread_removed` pauses or duplicate `dedicated` threads right after reconnect).
  - Serialize triggers per `target_workspace_id` and guard with an in-memory `triggering` set.
  - In one SQLite transaction **before** awaiting async Paseo RPCs: insert into `bot_schedule_runs(schedule_id, scheduled_for, message_id, outcome='running')` (enforcing `UNIQUE(schedule_id, scheduled_for)`) and advance `bot_schedules.next_run_at`.
- **Busy & offline guards**:
  - Check target agent state across `running | waiting | needs_input` plus any pending host/server queue items; if busy, record `skipped_running` (`ended_at = now`).
  - If Bot Host is offline/unsynced, record `skipped_offline`.
  - Track completion via `hosts.onTransition` to mark `bot_schedule_runs.outcome = 'completed'` / `'failed'` and set `ended_at`.
- **Confirmed missed-run & `max_runs` policy**:
  - Missed-run grace: `5 minutes` (if missed by `<= 5m`, run once; if older, skip and advance to next future slot—never burst).
  - `run_count` toward `max_runs` increments **only on successful scheduled completions** (`outcome = 'completed'`, never on `skipped_*`, `failed`, or manual `Run Once`). To prevent oversubscription, due checks reserve outstanding scheduled executions (`run_count + active_scheduled_runs >= max_runs` blocks starting another slot until an active run settles; once `run_count >= max_runs`, transition `status = 'completed'`).

---

## 10. HTTP API, SSE & Frontend Integration

### 10.1 REST & SSE Endpoints (`src/server/bot-routes.ts`)

- `GET /api/bot`, `POST /api/bot/enable`, `POST /api/bot/disable`, `PATCH /api/bot/config`, `POST /api/bot/repair`
- `POST /api/bot/threads`, `POST /api/bot/threads/:ws/agents`, `POST /api/bot/threads/:ws/pin`, `POST /api/bot/threads/:ws/title`, `POST /api/bot/threads/:ws/archive` (checks `{ canceled, error }` response), `DELETE /api/bot/threads/:ws` (recoverable soft-tombstone in `bot_threads.deleted_at` + `archiveWorkspace` + revoke agent tokens + detach active dispatch callbacks; hidden from both active and Archived Bot lists), `GET /api/bot/threads/archived` (served from `bot_threads` where `archived_at IS NOT NULL AND deleted_at IS NULL`, paginated), `POST /api/bot/threads/:ws/restore`
- `GET /api/bot/dispatches` (paginated, filterable by `botWorkspaceId` / `activeOnly`, enriched with live `hosts.agents` + `hosts.workspaces`)
- `GET /api/bot/files?path=.` (lazy single-directory listing matching `FilesPanel.vue`; skips `.git/`, hides `.local/` unless `includeLocal=1`), `GET /api/bot/file?path=...`, `PUT /api/bot/file` (optimistic lock `409`, blocks `.git/` and `.local/`), `POST /api/bot/files` (blocks `.git/` and `.local/`)
- `GET /api/bot/git/commits`, `GET /api/bot/git/diff`, `POST /api/bot/sync-projects`
- `GET/POST/PATCH/DELETE /api/bot/schedules...` + `/pause`, `/resume`, `/run`, `/logs`
- **SSE**:
  - Add lightweight `{ type: "bot-summary", enabled, counts, alerts }` to `/api/stream` (`src/shared/wire.ts` + `src/web/use-directory-stream.ts`), computed incrementally without double-counting visible dispatched agents in the global browser badge.
  - Add `/api/bot/stream` (generation/seq-based delta SSE, active only while `BotPage.vue` is mounted) for Bot threads, dispatches, and schedule updates.

### 10.2 Deep Links, Web Push & `App.vue` Reuse Fixes

- **Push & deep-link URL**: Use **`/?bot=<workspaceId>`** (matching LitePaseo's existing query-param routing, NOT `#/bot/...`). Update `public/sw.js` (`open-bot` postMessage + `?bot=` URL parsing) and `src/web/use-app-session.ts` so tapping a Bot Web Push notification focuses/navigates cleanly in both open and closed PWA windows.
- **`ViewingPresence`, auto-read, shortcuts & badge (`src/web/App.vue`)**:
  - Feed `BotPage.vue`'s active Bot agent key into `trackViewingPresence` (prevents sending Web Push while the user is actively reading that Bot thread!).
  - Enable auto-mark-read, `Cmd+/` model picker, and browser favicon/badge counts when `tab === "bot"` (deduplicating counts so a visible dispatched worker isn't counted twice in the tab title badge).
  - Provide a Bot-scoped `TIMELINE_CONTEXT` inside `BotPage.vue` so file links, diff previews, and timeline actions resolve against the active Bot agent.
- **`ChatHeader.vue` (`mode="bot"`)**:
  - Hide ordinary `Files`/`Changes`/`Search`/`Terminal` side-panel toggles in Bot mode (avoiding collision with `BotSidePanel.vue`'s `Dispatched | Knowledge | Schedules` tabs) and route the thread menu's Archive/Delete actions through Bot's bound-schedule confirmation dialog.
  - In ordinary chat mode, when viewing a target workspace recorded in `bot_dispatches`, show a compact `← Bot · <Bot Thread Title>` breadcrumb pill (reading the title from `bot_threads` so it works even if the Bot Host is temporarily offline!).

### 10.3 `BotPage.vue` Layout

- Lazy-loaded via `defineAsyncComponent` (zero first-paint bundle penalty).
- **Desktop**: 3-pane layout — Left `BotThreadList.vue` (Pinned + Recent + `⏰` badge + active-dispatch pills + `+ New` + Archived drawer), Center reused `ChatHeader` + `ConversationView` + `ComposerDock`, Right collapsible `BotSidePanel.vue` (`Dispatched` | `Knowledge` | `Schedules`).
- **Mobile / Compact (`<= 760px`)**: History-backed stack navigation (`Threads ↔ Conversation ↔ Right Panel Drawer`), matching `App.vue`'s `isCompact` pattern.

---

## 11. Failure Modes & Performance Guardrails

- **Idle CPU = 0 polling**: `BotBridge` uses event-driven `driver.observeFile`; the 3s safety sweep runs only while a Bot thread has an active running turn.
- **Lazy Knowledge browsing**: `GET /api/bot/files?path=...` loads one directory at a time (no unbounded recursive repo crawl).
- **Bounded reads & timelines**: `wholeTurns: false` on callback timeline extraction, `6 KiB` callback excerpt cap, `256 KiB` bridge stdin cap, `1 MiB` bridge request cap, max 4 concurrent target reconciliations on reconnect.
- **Clean teardown**: Repeated enable/disable cycles cancel subscriptions, timers, and pending promises fenced by `configGeneration`.

---

## 12. Phased Implementation & Verification Plan

### Phase 0: Real-Daemon Compatibility Spike — Verified (`0.21.6`, 2026-12-17)
Verified empirically against live Paseo `0.21.6` daemon (`yoga7i`, `@getpaseo/client@0.21.6` / `@getpaseo/protocol@0.21.6`):
1. **Capabilities & `~` resolution**: All required feature flags are `true`; `getDirectorySuggestions({ query: "~" })` returns `/home/<user>/...` entries (`dirname` resolves home cleanly).
2. **Remote FS permissions & performance**: Daemon umask yields `0700` on `.local/bridge/` and `0600` on `.local/bridge/.session`; atomic publish (`createFileEntry → readFile → writeFile → renameFileEntry`) took `16ms`; `observeFile` live push took `52ms` with nanosecond revision strings.
3. **`background: true` isolation**: Hidden in default `fetchWorkspaces()` / `fetchAgents()` (`false`), visible in `includeBackground: true` with `workspace.background: true` and `workspace.metadata` preserved. **Confirmed quirks handled by design**:
   - `createWorkspace({ background: true })` still registers a project record in `api.projects.list()` → Layer 2 LitePaseo filtering on `projects`, `project-suggestions`, and `emptyProjects` is required.
   - `fetchAgents({ includeBackground: true })` does not set `agent.background`, and `agent.metadata` is `{}` unless explicitly passed on `agent.metadata` → pass `agent.metadata: { litepaseoBot: true, botId: "default" }` and correlate via `bot_threads`.
4. **Env & credential survival**: `PASEO_AGENT_ID`, `PASEO_WORKSPACE_ID`, and `LITEPASEO_BOT_COOKIE` ALL survived 100% inside tool subprocesses on **Pi**, **Codex**, **Antigravity**, across **`switchAgentProvider` (`pi → codex`)**, and across **`archiveWorkspace → restoreWorkspace`** → `auth_mode = 'cookie'` (HMAC proof) works uniformly across all tested providers!
5. **Message IDs & queue receipts**: `createWorkspace.agent.clientMessageId` and `sendAgentMessage.messageId` both appear on `user_message` (`item.clientMessageId` & `item.messageId`) in `fetchAgentTimeline(..., { wholeTurns: false })`. **Confirmed quirk**: `sendAgentMessage(..., { activeTurnBehavior: "queue" })` returns `deliveryStatus: "queued"` even when the agent is idle (`"The agent is idle, so your message starts a turn now."`) → always rely on `trigger_message_id` timeline correlation rather than assuming `"queued"` means blocked behind another turn.

### Phase 1: Bot Foundation, Double Isolation & Knowledge Repo
- Step-wise SQLite `SCHEMA_VERSION = 2` migration (`src/server/schema.ts`, `src/server/store.ts`) + v1-compatible `src/server/backup.ts`.
- `BotManager` + `BotRepo` (enable/disable, capability gating, remote FS scaffold, `projects.md` sync).
- Single-subscription partitioning + `hosts.findAgent`/`hosts.agentFacts` + direct-route filtering (`host-directory.ts`, `hosts.ts`, `agent-routes.ts`, `project-routes.ts`, `message-routes.ts`, `timeline-routes.ts`, `send-queue.ts`, `notifier.ts`).
- `src/server/bot-routes.ts` (config, threads, Knowledge lazy tree/editor/Git history) + `/?bot=` deep links (`public/sw.js`, `use-app-session.ts`).
- Frontend: Sidebar **Bot** entry + lazy `BotPage.vue` (equal threads + reused chat + Knowledge panel).

### Phase 2: Authenticated File-Mailbox Bridge & Multi-Host Dispatch/Monitoring
- `.local/bin/lpbot.mjs` dumb forwarder (explicit stdin, command-aware timeouts, hash header) + `BotBridge` (`observeFile` retry loop, `bot_bridge_requests` durable receipts, token auth, atomic `.tmp` rename responses).
- Bridge commands (`hosts`, `projects`, `project add|create|clone|rename`, `profiles`, `providers`, `workspaces`, `agents`, `read`, `dispatch`, `send`, `status`, `activity`, `sync-projects`).
- `BotDispatcher` (immutable attempts, target-clock baseline + `trigger_message_id` correlation, `wholeTurns: false`, sibling-dispatch-aware callbacks, `pending` reconnect flush, `needs_input` badge + Web Push without waking Bot).
- Frontend: **Dispatched** tab + `← Bot` breadcrumb in `ChatHeader.vue`.

### Phase 3: LitePaseo-Managed Bot Schedules
- `BotScheduler` (DST/midnight-safe cron via `hourCycle: "h23"`, unique `(schedule_id, scheduled_for)` claims, synced-mirror gate, per-thread serialization, `dedicated`/`thread`/`new` modes, run retention).
- Bridge `schedule list|create|update|pause|resume|delete|run` (including `--target current`).
- Thread archive/delete bound-schedule dialog + runtime auto-pause alert banner + **Schedules** tab.

### Verification Strategy
- **Unit tests** (`tests/bot-*.test.ts`): `projects.md` merge/escaping/offline-host preservation, `BotBridge` auth/replay/concurrency/stdin/rename/timeout/crash-claim, `BotDispatcher` parallel Linux+macOS callbacks / `send --behavior queue` correlation / `needs_input` non-wake / `pending` reconnect flush, `BotScheduler` DST fall-back & spring-forward / midnight `00:00` / unique occurrence claims / deletion rules, schema v0/v1→v2 migration & v1 backup restore round-trip.
- **Integration tests**: HTTP API + multi-host mock drivers covering cross-host Host A → Host B dispatch, strict isolation across `/api/stream` and all direct project/archive routes, password rotation vs. host removal, and repeated enable/disable cleanup.
- **Browser E2E**: Playwright journey covering Enable Bot → create/pin/archive Bot Thread → Knowledge edit → Dispatched jump & `← Bot` return → mobile compact navigation.

---

## 13. Confirmed Product Decisions

All engineering findings from both independent reviews and all product choices are locked in for v1:

1. **Cross-host bridge path & permission boundary**: `lpbot.mjs read --cwd` and `dispatch --cwd` are strictly confined to registered Paseo project roots on each target host; `dispatch --mode` allows any mode supported by the target host (guided by `AGENTS.md` confirmation policy). (The Bot Host's OS user account remains part of the trusted computing base; explicit per-agent enrollment + `HMAC-SHA256` `LITEPASEO_BOT_COOKIE` proof where supported + `.session` nonce + confirmed running turn + project-root confinement prevent accidental cross-agent calls and limit prompt-injection blast radius.)
2. **Minimum Paseo version**: Latest Paseo (**`0.21.6+` / `main`**) is required across Bot Host and Target Hosts—no legacy pre-0.21 compatibility branches.
3. **Onboarding directory scope**: v1 supports **Create new `~/.litepaseo-bot`** (full isolation in both LitePaseo and official Paseo Desktop/CLI) or **Use existing directory in place** (isolated inside LitePaseo; existing visible projects/workspaces may remain visible in official Paseo clients, noted clearly in UI).
4. **Bot Thread `Delete` & remote `git init`**:
   - **Delete**: Recoverable soft-tombstone (`bot_threads.deleted_at` + `archiveWorkspace` + revoke agent tokens + detach callbacks), hidden from both active and Archived Bot lists without destructive `deleteAgent`.
   - **Remote `git init`**: Explicit user action (button in Knowledge panel or executed by Bot in chat)—no silent remote terminal execution during onboarding.
5. **Automation defaults (`BotScheduler`)**: **5-minute missed-run grace** (older missed slots skipped, no burst), **DST fall-back repeated hour fires once**, **`skipped_*` / `failed` / manual `Run Once` do not count toward `max_runs`**, and active `bot_schedules` pause automatically after `litepaseo restore` until re-enabled.
