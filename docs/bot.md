# LitePaseo Bot

**One coordinator above all your Paseo projects and machines.**

LitePaseo Bot gives you a dedicated top-level workspace for planning, routing, and running tasks across every Paseo host connected to your LitePaseo instance—without installing any Paseo daemon plugin, exposing inbound ports, or connecting external chat apps.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/readme-bot-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="images/readme-bot-light.png" />
  <img src="images/readme-bot-dark.png" alt="LitePaseo Bot coordinating parallel Linux and macOS builds across two Paseo hosts, with the Waiting status bar above chat and the Dispatched panel on the right." width="1280" />
</picture>

## Requirements

- Connected Paseo daemons running **0.21.6+** (on both the Bot host and target hosts).
- LitePaseo itself can run on a **clean machine** with no local Paseo daemon—Bot runs on whichever connected Paseo host you select.

## Enable Bot

1. Click **Bot** at the top of the sidebar.
2. Pick one connected Paseo host as your **Bot host** (where Bot threads and the knowledge folder live).
3. Choose the knowledge directory:
   - **Create new `~/.litepaseo-bot`** *(recommended)*: LitePaseo initializes a clean, multi-file knowledge layout automatically and keeps Bot workspaces hidden from ordinary Paseo project lists (`background: true`).
   - **Use an existing directory in place**: Point Bot at an existing control-center repository (such as a personal `dev_portal`) without overwriting your files.
4. Pick your default **Provider**, **Model**, **Thinking** level, and **Mode** (or prefill from an existing Paseo Agent Profile). Any provider installed on your Bot host—Codex, Pi, Claude Code, Antigravity, OpenCode, and more—works, and you can switch models or providers mid-conversation anytime.

## Equal Threads & Waiting Status

- **No special Main Thread**: All Bot threads are equal. Create one per project or initiative, **Pin** your everyday threads to the top, and **Rename**, **Archive / Restore**, or **Delete** threads as work wraps up.
- **Shared knowledge, isolated chat context**: Every Bot thread shares the same knowledge directory (`~/.litepaseo-bot`) while keeping its conversation history separate.
- **Live Waiting bar**: When a Bot thread dispatches remote work, its sidebar dot switches to **waiting** (or **needs input** if a worker asks for approval) and a compact **Waiting on N agents** bar appears above the chat with clickable chips that jump straight to each target workspace.

## Multi-File Knowledge Repository

Instead of squeezing everything into one flat `MEMORY.md`, LitePaseo seeds a layered Markdown layout you can browse, edit, and version with Git inside the **Knowledge** tab:

```text
~/.litepaseo-bot/
├── AGENTS.md              # Routing rules, cross-host dispatch policy, Git hygiene
├── CLAUDE.md              # @AGENTS.md pointer
├── projects.md            # Auto-synced multi-host project table (preserves your notes)
├── workflows/dispatch.md  # Default local isolation, worktree option, profile & test rules
├── projects/              # Per-project personal context, instances, and task notes
├── tasks/{active,archive} # Durable handoffs for multi-step or cross-platform work
├── templates/             # Starter templates for projects, tasks, and instances
├── skills/                # Reusable Markdown playbooks
└── .local/                # Git-ignored runtime bridge & scratch artifacts
```

- Click **Sync projects** in the Knowledge tab (or ask Bot in chat) to refresh the managed table in `projects.md` across all connected hosts—supporting identically named repositories across platforms (e.g., Linux and macOS) while keeping your custom prose untouched.
- Add any custom folders or files you like; the Knowledge panel browses lazily, shows Git commit history/diffs, and guards edits with optimistic locking (`409` on conflict).

## Cross-Host Dispatch & Project Management

Bot talks back to LitePaseo over your existing Paseo connection via an auto-synced, zero-dependency helper (`.local/bin/lpbot.mjs`)—so **target daemons never need to reach each other or reach LitePaseo over HTTP**, and nothing needs to be installed on remote machines.

From any Bot thread, you can ask Bot to:

- **Inspect all connected hosts**: list hosts (with platform/OS), registered projects, live Paseo Agent Profiles, available providers/models, active workspaces, and read project files before dispatching.
- **Create projects on any host**: register an existing directory (`project add`), create a new folder (`project create`), or clone a GitHub repository (`project clone`) onto any connected machine.
- **Dispatch parallel cross-host workers**: for example, run builds and smoke tests for a cross-platform app on Linux and macOS in parallel from one Bot thread.
- **Step into details anytime**: dispatched workers run as **ordinary, visible Paseo workspaces** under their target projects (default `local` checkout, with `--worktree` available on request). Click any card in **Dispatched** or the **Waiting** bar to inspect live logs, Changes diffs, Files, and Terminals, then click **`← Bot`** in the header to jump straight back.

## Kanban Plan

From a Bot thread, run `node .local/bin/lpbot.mjs board --help` for all card commands. Use `board list` to find a card and `board show <id>` to check it. For finished work, use `board update <id> --column Done`.

To permanently remove a card and its comments, run `node .local/bin/lpbot.mjs board delete <id>`. This leaves linked conversations and Bot threads intact. The command prints `{"ok":true}` on success and exits with an error if the card does not exist.

## Quiet, Outer-Thread Notifications

- While a Bot thread (or any ordinary Paseo coordinator thread) is waiting on delegated workers, **worker `turn-done` and `turn-failed` push notifications are suppressed automatically**, and the outer thread does not send premature `turn-done` alerts while waiting.
- You receive **one summary notification** from the outermost thread once delegated work finishes—while **`needs_input` permission and question prompts always notify immediately** so nothing stays blocked.
- Tapping a mobile PWA push notification jumps directly to the exact Bot or workspace thread, even when waking from background suspension.

## Bot Schedules

Open the **Schedules** tab in Bot—or ask Bot directly in chat (e.g., *"Every weekday at 9 AM, summarize open PRs and failing checks across all hosts"*):

- **Dedicated thread** *(default)*: owns a reusable thread badged with `⏰`; archiving the thread clears history and the next run opens a fresh thread automatically.
- **Existing thread**: sends scheduled prompts into a specific Bot thread (archiving/deleting that thread prompts you to pause or retarget bound schedules).
- **New thread**: opens a brand-new Bot thread for each run.
- Supports standard 5-field cron, IANA timezones (DST-safe), optional per-schedule provider/model overrides, `maxRuns` (counting successful scheduled runs only), `expiresAt`, run logs, and one-click **Run now**.

## Security Boundaries

- Every bridge request requires a live Paseo `PASEO_AGENT_ID`, an active running turn, a per-connection `.session` nonce, and an `HMAC-SHA256` proof derived from a launch-time `LITEPASEO_BOT_COOKIE` (never written to disk).
- Cross-host `read` and `dispatch` paths are **strictly confined to registered Paseo project roots** on each target host.
- Destructive remote operations (`removeProject`, remote file deletion, daemon config/password mutation, LitePaseo auth/settings) are excluded from the bridge.

For internal architecture and protocol details, see [docs/bot-design.md](bot-design.md).
