<img src="public/icons/mark.svg" width="56" height="56" alt="" />

# LitePaseo

**Your Paseo agents, in a lighter web UI.**

Keep track of coding agents across machines, read their output, switch providers mid-chat, manage Git changes, and respond when they need your input—from a desktop browser or your phone. One console for your existing Paseo daemons, designed to stay open all day without keeping your browser busy.

Supports Paseo daemons up to **0.19** · Requires **Node.js 24.11+**

[Install](#install-and-start) · [What you can do](#what-you-can-do) · [Why LitePaseo](#why-litepaseo) · [Remote access](#https--remote-access) · [CLI & Config](#everyday-commands)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/readme-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="docs/images/readme-light.png" />
  <img src="docs/images/readme-dark.png" alt="LitePaseo showing agent conversations grouped by workspace, syntax-highlighted code with wrap/copy actions, usage indicators, and model, thinking, and access controls in the composer." width="1280" />
</picture>

*Your workspaces, conversations, usage summary, and agent controls in one view. Shown with demo data.*

## Why LitePaseo?

An agent dashboard often stays open for hours. LitePaseo leaves more CPU and memory available for your agents and the rest of your work, with battery life in mind.

In our local comparison with the **official Paseo 0.15.4 web UI**:

| Resource | LitePaseo used |
| --- | --- |
| Browser CPU | **91–95% less** across the tested waiting and streaming scenarios |
| Browser memory | **55–73% less** sampled peak PSS |
| Compressed JavaScript + CSS | **92% less** — 290 KiB vs. 3,764 KiB, including the deferred renderer |

Measured in headless Chromium on the same Linux laptop, with five runs per UI per scenario. In that benchmark LitePaseo used 1 fps status animation and 500 ms message batching; the current **Wake + Pull** timeline pulls running watched chats every 1.5 s and does **zero polling while idle**, and host connections use Paseo 0.19's `createLeanHostClient` for lightweight, forward-compatible protocol parsing. These are resource measurements; battery runtime has not been measured.

**[Read the full comparison →](docs/performance-plan.md)** for workload details, latency, rendering differences, raw data, and reproduction steps.

The approach is simple: update less often, send only changes, keep rendered history bounded, and pause streams while a tab is hidden. Recently opened conversations stay rendered but idle, so switching back costs neither a re-render nor a re-download. Everything ships in one npm package, with no separate database service to deploy.

## What you can do

### Multi-host, workspaces & live board

- **Multi-host console**: manage workspaces and conversations across multiple Paseo daemons from one interface, with live status and daemon versions.
- **Projects, pins, labels & archive recovery**: pin projects (synced across devices), assign color-coded workspace labels, batch-archive workspaces with a 6-second Undo toast (`Cmd/Ctrl+Z`) and safe dirty-worktree protection, and restore archived sessions any time.
- **Flexible workspace & session creation**: add projects from existing host folders, GitHub clone, or new folders; create worktrees from a new branch, existing branch, PR number, or existing worktree; import existing local CLI sessions (Claude Code, Codex, Pi, Antigravity, and more); or fork any conversation into a new draft with its context carried over.
- **Multi-session workspaces & Command Center (`Cmd/Ctrl+K`)**: run multiple agent tabs in one workspace (with an **All sessions** picker, per-session rename, and tab close), jump across workspaces, files, actions, and Agent Profiles from the Command Center, and track work on the live **Agents Kanban Board** (with filters, sorting, detail drawers, and inline permission approval) or the built-in Markdown **Task Board**.

### Conversations & rich reading

- **Instant switching & long-history reading**: recent conversations reopen scrolled where you left them and fetch only deltas; scroll back through full history on demand, jump via the prompt outline rail, and search across the full conversation.
- **Selection bar, tables & image gallery**: highlight text to copy or quote into the composer (`Add to chat`), copy Markdown tables as GFM or native PNG images (including multi-cell selection), inspect conversation images in a zoomable multi-image gallery, and hover desktop links for file-size or page-title previews.
- **Grouped tools, Block Details & structured cards**: consecutive same-file reads/writes/edits collapse into a single row with cumulative diff stats; inspect long tool calls, reasoning, or todos in a resizable **Block Details** panel / mobile drawer; pin a live Todo checklist; and view delegated and provider subagents (Claude Task, Codex, pi-subagents) live and read-only.
- **Sandboxed Interactive UI (```` ```app ```` & `/ui`)**: let agents answer with self-contained interactive calculators, sliders, clickable SVG diagrams, and simulators rendered inline in an offline opaque-origin sandbox—with zero daemon plugins, automatic light/dark theming, lazy loading (~3.6 kB gzip), and safe `draft` / confirmed `send` actions back to the composer.
- **Customizable reading & appearance**: configure content width, font size, chat detail density (Full / Compact / Replies), auto-expand thinking or failed tools, interactive view defaults, and send shortcut in **Settings → Reading & Chat**, and choose themes and color palettes in **Settings → Appearance**.

### Composer, switching & queueing

- **Searchable Model Picker & mid-chat provider switching**: search models across providers (`Cmd/Ctrl+/`), prioritize configured `shownModels` with collapsible legacy models, cycle thinking levels (`Cmd/Ctrl+Shift+/`), save the current setup as a reusable Agent Profile in one click, and **switch providers mid-chat** on Paseo 0.19 hosts while preserving conversation context.
- **Host-native persistent message queues**: on Paseo 0.19+ hosts, queued messages live on the daemon—staying synchronized with official Paseo Desktop/Mobile clients and surviving restarts—with steer-first **Steer now / Send now** promotion and withdraw-to-composer editing. Older daemons automatically fall back to LitePaseo's durable server send queue (with pause, resume, reorder, and delivery verification).
- **Steer, Interrupt, Rewind & smart composer**: choose Queue, Interrupt, or native Steer (see [provider support](docs/provider-message-delivery.md)), rewind conversations (and tracked files where supported), autocomplete `/` commands/skills and `@` workspace files, recall prompt history (`↑`/`↓`), paste rich-text links or long blocks as collapsible chips, and attach files or images (with automatic 2000 px resizing and daemon-uploaded image previews).

### Git, files, terminals & services

- **Full Git & PR workflow (`Changes` panel)**: review uncommitted changes or diff against a base branch, browse commit history, add inline diff review comments to send directly to the agent, commit (with optional generated messages), push, create pull requests, and inspect PR status & CI checks.
- **Workspace files & terminals**: filter the **Files** tree by name, open files with syntax highlighting and line links directly from agent messages, copy paths, download binary or text files, and open interactive xterm terminals with terminal profiles.
- **Workspace scripts & public tunnel sharing**: start and stop `paseo.json` scripts and services from the chat header, open local service ports, and share running services at public HTTPS URLs via Paseo 0.19 tunnel providers (`cloudflared`, Tailscale Funnel, etc.).

### Host management, usage & mobile PWA

- **Complete Host Settings**: configure unified **Agent tools** groups, providers (including `shownModels` and online CLI updates), Agent Profiles (with creation-only `systemPrompt`), host metadata generation instructions, terminal profiles, skills, **Plugin Gallery & Scorecards**, Relay protection, **Tailscale**, **Connected devices**, and remote daemon restarts/updates—accessible from **Hosts → Settings** or directly from **Settings → Host settings**.
- **Usage monitoring**: track provider quotas across hosts with exhaustion forecasts (`runsOutAt`), balance & enterprise spend details, on-demand manual quota refreshes (such as Antigravity), and automatic cache invalidation when turns finish.
- **Mobile PWA, per-device notifications & centralized AI helpers**: install as a desktop or phone web app, configure independent Web Push toggles (**Needs input**, **Turn fails**, **Turn finishes**), and set up **Voice input** and **Next message suggestions** once in LitePaseo for every connected host.

## Install and start

You need **Node.js 24.11 or newer**, npm, and at least one existing Paseo daemon. The server targets Linux and macOS; live validation has primarily been on Linux.

```sh
npm install --global litepaseo
litepaseo start
litepaseo token
```

1. Open **http://127.0.0.1:8787** on the machine running LitePaseo.
2. Sign in with the access token printed by `litepaseo token`. If TOTP is enabled, enter your authenticator code as well.
3. Open **Hosts** and add your daemon using a connection URL, pairing offer, or SSH target supported by the Paseo SDK.
4. Open an existing conversation or create a new session.

The npm package includes the built web interface; installation requires no frontend build. `start` runs LitePaseo in the background with crash recovery and rotating logs. It does not install or start Paseo daemons for you.

### HTTPS & remote access

LitePaseo serves HTTP on `127.0.0.1:8787`. For access from your phone or another machine, **put an HTTPS tunnel or reverse proxy in front of it**. We recommend **Cloudflare Tunnel**: it gives you an HTTPS address without opening an inbound port on your machine.

1. Follow [Cloudflare's tunnel setup](https://developers.cloudflare.com/tunnel/get-started/) to create a tunnel and run `cloudflared` on the same machine as LitePaseo.
2. Add a published application route for a hostname such as `agents.example.com`, pointing to **`http://127.0.0.1:8787`** (service type **HTTP**).
3. Open `https://agents.example.com` and sign in with your LitePaseo access token.

Keep LitePaseo's default localhost binding; Cloudflare handles HTTPS in front of it. A signed-in session can run commands through your agents, so on a public hostname also enable **Cloudflare Access** and an authenticator code: see [Protecting LitePaseo with Cloudflare Access](docs/cloudflare-access.md). Push notifications keep working behind Access. An existing HTTPS reverse proxy works too, provided it supports streaming responses (SSE) without buffering.

## Features & setup

### Phone app, notifications & security

When any foreground browser is viewing a conversation, notifications for that conversation are suppressed on every device connected to the same LitePaseo instance. Switching away restores notifications for new events; suppressed events are not replayed. Disconnected browsers stop suppressing within 45 seconds.

Open your HTTPS address and install from the browser's menu. On iPhone/iPad, use Safari → Share → **Add to Home Screen**, then open the installed app to enable push notifications. Under **Settings → Notifications**, each device independently controls:

- **When an agent needs your input** (permission requests and questions)
- **When a turn fails** (errors and failed runs)
- **When a turn finishes** (completed replies)

For Apple devices, set a contact once with `litepaseo config set push-subject mailto:you@example.com` and restart (see [Configuration](#configuration)). If browser push registration fails, see [Web Push troubleshooting](docs/troubleshooting.md#web-push-registration-errors).

Optional two-factor sign-in (TOTP) is under **Settings → Authenticator code**; signed-in devices can be revoked in Settings. If you lose your authenticator, run `litepaseo totp-reset` on the server.

The access token is generated on first start. Choose your own with `litepaseo token set`, or replace it with `litepaseo token rotate` if it may have leaked. Both take effect immediately and sign out every browser. A token sent as `Authorization: Bearer` (for scripts) is accepted only on direct connections, never through a tunnel or proxy, and only while authenticator sign-in is off.

### Host settings

Open **Hosts → Settings** beside a connected host—or jump straight there from **Settings → Host settings**—to configure:

- **General & Agent tools**: unified **Agent tools** master and group toggles (`Orchestration`, `Schedules`, `Change requests`, `Browser`) on Paseo 0.19+ daemons (with legacy toggles on older hosts), idle cleanup, restart recovery, and host-wide appended instructions.
- **Providers**: enable/disable providers, pick prioritized `shownModels`, add custom models/providers, inspect diagnostics, and check or install provider CLI updates.
- **Agent profiles, Metadata & Terminals**: manage named Agent Profiles (including creation-only `systemPrompt`), host-wide metadata generation providers and `instructions`, and terminal profiles.
- **Skills & Plugins**: manage agent skills, enable/disable/reload/remove plugins, and browse the **Plugin Gallery** with Paseo 0.19 **Scorecards** (health grades, review summaries, revision history, and sponsor/project links).
- **Network, Devices & Daemon**: configure Relay connections and protected E2EE enforcement, toggle **Tailscale** with disconnect confirmation, inspect on-demand **Connected devices** and permissions, view full daemon status, and trigger remote **Restart** or **Update & restart** (Desktop-managed daemons update through Paseo Desktop).

Changes are saved on that Paseo host and apply to all its clients. Save explicitly; reload if another client changed the configuration. Remote restart and update jobs continue on the LitePaseo server if you leave the page (see [remote daemon lifecycle notes](docs/troubleshooting.md#remote-daemon-restarts--updates)). Provider credentials and arbitrary runtime environment overrides stay managed on the host and are never exposed in this form.

### Interactive UI (```` ```app ```` & `/ui`)

LitePaseo can render self-contained HTML, CSS, SVG, and vanilla JavaScript views inline inside conversations—without installing any Paseo daemon plugin or loading any heavy runtime on first paint.

- **Use on demand in any thread**: type `/ui <request>` in the composer (with `/` autocomplete). LitePaseo attaches the short rendering instructions as a collapsible notice while keeping your prompt text clean in the timeline, outlines, copies, and rewinds.
- **Enable for new sessions**: toggle the **Interactive UI** chip in **New session** (or turn on **Settings → Reading & Chat → Interactive UI in new sessions** to make it the default) to append the ~170-token instruction block to the new agent's `systemPrompt`.
- **Hardened offline sandbox**: every ```` ```app ```` block runs inside an opaque-origin `<iframe>` served from `/__genui-sandbox` with strict CSP (`sandbox allow-scripts; default-src 'none'; connect-src 'none'; frame-ancestors 'self'`), leaving the main console's CSP untouched. Host theme variables, auto-sizing, and `window.litepaseo.draft(text)` / `send(text)` travel over a private `MessageChannel` gated on real user clicks.
- **Safe send policy & state preservation**: under **Settings → Reading & Chat → Interactive view send actions**, choose **Confirm** (default: shows the full message in a confirmation dialog focused on **Cancel**) or **Draft only** (always fills the composer). Up to 4 live views keep their interactive state while scrolling or toggling **Code / Preview**, with **Reset**, **Expand**, and **Collapse** controls on every card.

### Voice input

Voice input is off until you add a transcription service in **Settings → Voice input**: a base URL (`https://api.openai.com/v1` by default), an API key, and a model (`gpt-transcribe` by default). The microphone button then appears in the composer on every device. Recording needs HTTPS or localhost. Audio uploads to LitePaseo while you speak.

LitePaseo uses a Realtime transcription connection when supported; file-only services receive phrases at natural pauses through `/audio/transcriptions` (long continuous speech splits after 30 seconds). Recognized text appears above the composer while recording and inserts into your draft when you stop. The key stays on the server and is included in backups; Paseo daemons are not involved. Reverse proxies must allow WebSocket upgrades on `/api/dictation/stream`.

List every language you speak, such as `zh, en` when mixing languages. Under **Vocabulary**, add names and terms the model should spell correctly. `gpt-transcribe` receives these as `languages[]` and `keywords[]`; Whisper-style models (`whisper-1`, `gpt-4o(-mini)-transcribe`, Groq, local Whisper servers) receive a single `language` (when exactly one is listed) and vocabulary as a `prompt`. If a model rejects the language field, LitePaseo retries once with the other format.

### Next message suggestions

Set up one OpenAI-compatible chat endpoint in **Settings → Next message suggestions** to predict an editable follow-up prompt after completed turns across all connected hosts—without installing any daemon plugin. Press `Tab` in an empty composer to accept a suggestion, and use **Test** in Settings to verify the endpoint. API keys are origin-bound and stay on the LitePaseo server.

### Instance name

Set **Settings → Instance → Instance name** to distinguish multiple LitePaseo servers. The name appears in browser tabs, the sidebar, and the sign-in screen, and updates connected pages immediately. Clear the name to restore **LitePaseo**.

## Everyday commands

| Command | Purpose |
| --- | --- |
| `litepaseo start` | Start in the background |
| `litepaseo status` | Show state, address, uptime, and processes (`--json` for scripts; exits 3 when stopped) |
| `litepaseo stop` | Stop the background service |
| `litepaseo restart` | Restart a manually launched instance (also after an upgrade) |
| `litepaseo logs` | Show recent logs (`-n 500` for more, `-f` to follow) |
| `litepaseo token` | Print the sign-in token |
| `litepaseo token set` | Choose your own token (at least 16 characters; typed without echo or read from stdin) |
| `litepaseo token rotate` | Replace the token with a new random one |
| `litepaseo serve` | Run in the foreground |
| `litepaseo version` | Show the installed and running versions (`--json` for scripts) |
| `litepaseo -v` | Print just the installed version number (also `--version`) |
| `litepaseo --help` | List commands; `litepaseo help <command>` explains one |

For automatic startup, install a systemd user service on Linux or a LaunchAgent on macOS:

```sh
litepaseo service print
litepaseo stop
litepaseo service install
```

Use `litepaseo service restart` for an OS-managed installation. Linux startup before login requires user lingering; macOS starts the service at login. Reinstall the service after changing its environment settings or Node/CLI paths.

### Configuration

Save settings once with `litepaseo config`; they apply on every start and are included in backups:

```sh
litepaseo config                                         # show settings and where each comes from
litepaseo config set push-subject mailto:you@example.com
litepaseo config set port 9000
litepaseo config unset port                              # back to the default
litepaseo restart                                        # apply (or: litepaseo service restart)
```

| Key | Default | Purpose | Environment override |
| --- | --- | --- | --- |
| `port` | `8787` | HTTP port | `LITEPASEO_PORT` |
| `bind` | `127.0.0.1` | Listening address | `LITEPASEO_BIND` |
| `push-subject` | `mailto:litepaseo@example.com` | Contact for push services (see below) | `LITEPASEO_PUSH_SUBJECT` |
| `compression` | `on` | Compress API responses and live streams (`on` or `off`) | `LITEPASEO_COMPRESSION` |

An environment variable, when set, wins over the saved value for that run. `LITEPASEO_HOME` (default `~/.litepaseo`) chooses the data directory itself, so it is only an environment variable.

**`push-subject`** is the signed contact address LitePaseo includes when handing a notification to Apple, Google, or Mozilla. It is never shown to users or emailed, and can be any `mailto:` address or `https://` URL you control (such as your console address). Replace the placeholder default with a real one; Apple is the strictest about this value.

LitePaseo's data directory contains credentials and settings. Conversation history stays on your daemons, and drafts stay in browser storage.

### Backups, upgrades & troubleshooting

Run `litepaseo backup /path/to/new-backup-directory` before upgrading; the destination must not exist. Keep backups private because they include credentials. Use `litepaseo help restore` for recovery instructions.

Upgrade with `npm install --global litepaseo`, then run `litepaseo restart` (or `litepaseo service restart` for an OS-managed installation). After an upgrade, open browser tabs offer a one-click reload banner.

Conversations taking longer than 3 seconds are logged without content (`litepaseo logs -n 2000 | grep timeline_slow`). See [Troubleshooting](docs/troubleshooting.md) for timeline latency breakdown fields, proxy SSE buffering, Web Push browser fixes, and Paseo 0.19 relay E2EE / host key diagnostics.

## How it fits together

```text
Browser / installed web app
  Vue 3 + Markstream
           │
           │ HTTP actions + Server-Sent Events
           ▼
LitePaseo server
  Node.js + Hono + SQLite
           │
           │ Official Paseo SDK (lean client)
           ├── Paseo daemon · machine A
           └── Paseo daemon · machine B
```

The **browser** renders the interface and keeps local drafts. It receives only the changes it needs to display.

The **server** owns daemon connections, authentication, shared subscriptions, notifications, and bounded timeline updates. SQLite stores LitePaseo's metadata, including hosts, the board, and signed-in devices. Daemon credentials stay here.

The **daemons** run the agents and own their conversation history. LitePaseo is a client of those daemons; no daemon plugin is required.

Everything ships as one npm package: a Node service and prebuilt browser assets. There is no separate database service to deploy.

## Run from source

From a checkout of this repository:

```sh
npm ci
npm run build
node dist/server/cli.mjs start
node dist/server/cli.mjs token
```

For frontend development, run `node dist/server/cli.mjs serve` and `npm run dev` in separate terminals. The development proxy targets port 8787.

To test a local npm installation:

```sh
npm run build
npm pack
npm install --global ./litepaseo-<version>.tgz
litepaseo start
```

Validation:

```sh
npx playwright install chromium
npm run check
node tests/package.mjs
```

## Further reading

- [Troubleshooting](docs/troubleshooting.md) — slow conversation diagnostics, proxy buffering, Web Push fixes, and Paseo 0.19 relay E2EE errors.
- [Protecting LitePaseo with Cloudflare Access](docs/cloudflare-access.md).
- [Provider message delivery support](docs/provider-message-delivery.md) — Queue, Steer, and Interrupt behavior by provider.
- [Markstream integration and measurements](docs/markstream-integration-validation.md).
- [LitePaseo vs. official Paseo web UI](docs/performance-plan.md) and the [benchmark harness](benchmarks/README.md).

## License

[MIT](LICENSE).
