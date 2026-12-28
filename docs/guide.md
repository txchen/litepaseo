# LitePaseo Guide

Detailed setup, feature configuration, security, and CLI reference for LitePaseo. For a quick overview and installation, see [README.md](../README.md).

## Contents

- [LitePaseo Bot](bot.md)
- [Interactive UI (`app` & `/ui`)](#interactive-ui-app--ui)
- [HTTPS & remote access](#https--remote-access)
- [Phone app, notifications & security](#phone-app-notifications--security)
- [Paseo 0.21 features](#paseo-021-features)
- [Navigation and search](#navigation-and-search)
- [Host settings](#host-settings)
- [Voice input](#voice-input)
- [AI helper (suggestions & auto-title)](#ai-helper-suggestions--auto-title)
- [Instance name](#instance-name)
- [Everyday commands & autostart](#everyday-commands--autostart)
- [Configuration](#configuration)
- [Backups, upgrades & troubleshooting](#backups-upgrades--troubleshooting)
- [Run from source](#run-from-source)

---

## Interactive UI (`app` & `/ui`)

LitePaseo renders native JSON templates and custom HTML, CSS, SVG, and vanilla JavaScript views inline—without installing any Paseo daemon plugin or loading any heavy runtime on first paint.

- **Use on demand in any thread**: type `/ui <request>` in the composer (with `/` autocomplete). LitePaseo attaches the short rendering instructions as a collapsible `<system-notice>` while keeping your prompt text clean in the timeline, outlines, copies, and rewinds.
- **Enable for new sessions**: toggle the **Interactive UI** chip in **New session** (or enable **Settings → Reading & Chat → Interactive UI in new sessions** to make it the default) to append the rendering instructions to the new agent's `systemPrompt`.
- **Built-in templates**: use a top-level ```` ```app template="gallery" title="Covers" ```` fence (title optional) with a JSON body. Use Markdown for simple images, static tables and prose.
  - `gallery` — `{"mode":"compare","items":[{"src":"lp-image://a.png"},{"src":"lp-image://b.png","pixelated":true}]}`. Default tabs, grid or pair comparison; click to zoom.
  - `choices` — `{"prompt":"Ship?","options":[{"label":"Now"},{"label":"Later"}]}`. Optional `"mode":"multi"`; confirming drafts the selection unless `"submitMode":"send"`.
  - `metrics` — `{"kpis":[{"label":"Builds","value":12}],"bars":[{"label":"Passed","value":10,"max":12}]}`. Optional `table` with `columns`, `rows` and `sortable`.
  - `steps` — `{"steps":[{"title":"Review","status":"active","details":"Check screenshots","refs":["ui.png"]}]}`. Status: done, active, pending or blocked.
  - Any template accepts `"actions":[{"label":"Continue","draft":"Next phase"}]`; a step can have one `action`. Use either `draft` or `send`.
- **Local images**: use `<img src="lp-image:///tmp/cover.png">` for an absolute path on the agent’s host or `img.src = "lp-image://docs/cover.jpg"` for a path relative to its working directory. Use complete quoted literals, including in JS arrays, not computed paths or base64. LitePaseo loads up to 16 distinct raster files per card through the authenticated image proxy.
- **Custom visuals**: a ```` ```app ```` block without a template gets themed native controls and `.card`, `.row`, `.grid`, `.pill`, `.primary`, `.muted` defaults. Your CSS overrides them. Only this HTML mode runs inside an opaque-origin `<iframe>` served from `/__genui-sandbox` with strict CSP (`sandbox allow-scripts; default-src 'none'; connect-src 'none'; frame-ancestors 'self'`), leaving the main console's CSP untouched. Host theme variables, clamped `ResizeObserver` auto-height, and `window.litepaseo.draft(text)` / `send(text)` travel over a private `MessageChannel` gated on real user clicks.
- **Safe send policy & state preservation**: under **Settings → Reading & Chat → Interactive view send actions**, choose **Confirm** (default: shows the full message in a confirmation dialog focused on **Cancel**) or **Draft only** (always fills the composer). Both modes share this policy and preserve state across **Code / Preview** and **Collapse** until **Reset**. Scrolling can pause offscreen sandboxes beyond the four-frame budget.

## HTTPS & remote access

LitePaseo serves HTTP on `127.0.0.1:8787`. For access from your phone or another machine, **put an HTTPS tunnel or reverse proxy in front of it**. We recommend **Cloudflare Tunnel**: it gives you an HTTPS address without opening an inbound port on your machine.

1. Follow [Cloudflare's tunnel setup](https://developers.cloudflare.com/tunnel/get-started/) to create a tunnel and run `cloudflared` on the same machine as LitePaseo.
2. Add a published application route for a hostname such as `agents.example.com`, pointing to **`http://127.0.0.1:8787`** (service type **HTTP**).
3. Open `https://agents.example.com` and sign in with your LitePaseo access token.

Keep LitePaseo's default localhost binding; Cloudflare handles HTTPS in front of it. A signed-in session can run commands through your agents, so on a public hostname also enable **Cloudflare Access** and an authenticator code: see [Protecting LitePaseo with Cloudflare Access](cloudflare-access.md). Push notifications keep working behind Access. An existing HTTPS reverse proxy works too, provided it supports streaming responses (SSE) without buffering.

## Phone app, notifications & security

When any foreground browser is viewing a conversation, notifications for that conversation are suppressed on every device connected to the same LitePaseo instance. Switching away restores notifications for new events; suppressed events are not replayed. Disconnected browsers stop suppressing within 45 seconds.

Open your HTTPS address and install from the browser's menu. On iPhone/iPad, use Safari → Share → **Add to Home Screen**, then open the installed app to enable push notifications. Under **Settings → Notifications**, each device independently controls:

- **When an agent needs your input** (permission requests and questions)
- **When a turn fails** (errors and failed runs)
- **When a turn finishes** (completed replies)

Turns driven by an active coordinator agent—whether through Paseo's built-in delegation or [LitePaseo Bot](bot.md)—automatically keep child `turn-done` and `turn-failed` pushes quiet while the outer thread is waiting, so you receive one summary alert from the outermost conversation. Permission and question prompts (`needs_input`) always notify immediately and deep-link straight to the exact thread when tapped on mobile PWA.

For Apple devices, set a contact once with `litepaseo config set push-subject mailto:you@example.com` and restart (see [Configuration](#configuration)). If browser push registration fails, see [Web Push troubleshooting](troubleshooting.md#web-push-registration-errors).

Optional two-factor sign-in (TOTP) is under **Settings → Authenticator code**; signed-in devices can be revoked in Settings. If you lose your authenticator, run `litepaseo totp-reset` on the server.

The access token is generated on first start. Choose your own with `litepaseo token set`, or replace it with `litepaseo token rotate` if it may have leaked. Both take effect immediately and sign out every browser. A token sent as `Authorization: Bearer` (for scripts) is accepted only on direct connections, never through a tunnel or proxy, and only while authenticator sign-in is off.

## Paseo 0.21 features

- **Waiting** means a turn has ended but the agent is waiting on background work. Look for the hollow dot and the Waiting label in the Running column. Unlike **Needs you**, it does not ask for input.
- Open **Subagents** to jump to a delegated agent on another connected host. Workspace, branch, pull request and CI details appear when the daemon supplies them.
- Choose **Archived agents** from a workspace menu or Command Center to search and reopen a saved provider session. Sessions without a persistence handle are unavailable. Use **Archived workspaces** to recover an entire workspace.
- On **New session → Tool policy**, list trusted tools one per line, for example `Read` or `mcp:docs:search`. These tools are approved without prompting. Optionally deny other permission requests. Policies apply to this new session only.
- **Hosts → Password** updates the password LitePaseo saves for reconnection without removing the host. To rotate the password for all clients, explicitly select **Also change the password on the daemon** and confirm. Leaving the password blank removes it. Other clients may need to reconnect.

Features requiring daemon support appear only on compatible hosts. Older daemons still use agent history for archived workspaces.

## Navigation and search

- Press **Cmd/Ctrl + K**. **Workspaces** and **Sessions** ignore sidebar filters. Sessions puts recent visits first. Type at least two characters to include archived workspaces or, on compatible hosts, archived agents. Check the host and the action label: **reopen** resumes an agent; **restore workspace** brings the workspace back.
- **Messages** searches connected hosts only after you submit, with separate **Active** and **Archived** scopes. Active search scans all active sessions on connected hosts (three at a time) and jumps directly to the matched message. Archived search is available on hosts supporting archived-agent filtering, paginates through archived history newest-first, and reopens or restores the chosen session. Use **Stop** / **Resume** to pause long scans; for all matches inside one thread, use **Search conversation**. No conversation content is indexed or saved for search.
- In **Actions**, open a submenu to choose a model, thinking level, profile, theme, host filter or file, or use **Jump to prompt** to filter recent prompts. Escape or Backspace in an empty search returns to the previous level.
- Hold **Alt** and press **backquote** (the key below Escape on US keyboards) to cycle through up to ten recent sessions in this tab. Shift reverses the direction. Release Alt to switch, or press Escape to cancel. On touch screens, long-press the conversation title for the sessions list.
- **View options → Status** separates running turns, waiting agents, failures and unread results. **Hide done** works with all three views. Hover over a workspace for a short reply preview, or long-press the row on a phone. A preview never marks the session read.
- The model picker’s **Recent** filter lists up to six choices per host, saved locally in this browser. Unavailable models are omitted.
- A shared email-labelled subscription with the same report ID, source, plan and quota periods can appear on one usage card even if the daemon reset times differ by up to a minute. The card shows one snapshot, not a sum; Refresh targets all listed machines.

## Host settings

Open **Hosts → Settings** beside a connected host—or jump straight there from **Settings → Host settings**—to configure:

- **General & Agent tools**: unified **Agent tools** master and group toggles (`Orchestration`, `Schedules`, `Change requests`, `Browser`) on Paseo 0.19+ daemons (with legacy toggles on older hosts), idle cleanup, restart recovery, and host-wide appended instructions.
- **Providers**: enable/disable providers, pick prioritized `shownModels`, add custom models/providers, inspect diagnostics, and check or install provider CLI updates.
- **Agent profiles, Metadata & Terminals**: manage named Agent Profiles (including creation-only `systemPrompt`), host-wide metadata generation providers and `instructions`, and terminal profiles.
- **Skills & Plugins**: manage agent skills, enable/disable/reload/remove plugins, and browse the **Plugin Gallery** with Paseo 0.19 **Scorecards** (health grades, review summaries, revision history, and sponsor/project links).
- **Network, Devices & Daemon**: configure Relay connections and protected E2EE enforcement, toggle **Tailscale** with disconnect confirmation, inspect on-demand **Connected devices** and permissions, view full daemon status, and trigger remote **Restart** or **Update & restart** (Desktop-managed daemons update through Paseo Desktop).

Changes are saved on that Paseo host and apply to all its clients. Save explicitly; reload if another client changed the configuration. Remote restart and update jobs continue on the LitePaseo server if you leave the page (see [remote daemon lifecycle notes](troubleshooting.md#remote-daemon-restarts--updates)). Provider credentials and arbitrary runtime environment overrides stay managed on the host and are never exposed in this form.

## Voice input

Voice input is off until you add a transcription service in **Settings → Voice input**: a base URL (`https://api.openai.com/v1` by default), an API key, and a model (`gpt-transcribe` by default). The microphone button then appears in the composer on every device. Recording needs HTTPS or localhost. Audio uploads to LitePaseo while you speak.

LitePaseo uses a Realtime transcription connection when supported; file-only services receive phrases at natural pauses through `/audio/transcriptions` (long continuous speech splits after 30 seconds). Recognized text appears above the composer while recording and inserts into your draft when you stop. The key stays on the server and is included in backups; Paseo daemons are not involved. Reverse proxies must allow WebSocket upgrades on `/api/dictation/stream`.

List every language you speak, such as `zh, en` when mixing languages. Under **Vocabulary**, add names and terms the model should spell correctly. `gpt-transcribe` receives these as `languages[]` and `keywords[]`; Whisper-style models (`whisper-1`, `gpt-4o(-mini)-transcribe`, Groq, local Whisper servers) receive a single `language` (when exactly one is listed) and vocabulary as a `prompt`. If a model rejects the language field, LitePaseo retries once with the other format.

## AI helper (suggestions & auto-title)

Configure an AI helper in **Settings → AI helper** to power two features across all connected hosts without installing any daemon plugin:

- **Next-message suggestions**: predicts an editable follow-up prompt after completed turns (`Tab` in an empty composer to accept).
- **Auto-title sessions**: generates a short session title on demand from a thread menu.

Each feature can be toggled independently once configured. Two backends are supported:

- **OpenAI-compatible API**: set a base URL, API key, and model (API keys are origin-bound and stay on the LitePaseo server).
- **Local Pi CLI**: reuses providers already logged into `pi` on the LitePaseo server without entering an API key. LitePaseo detects available models via `pi --list-models` and runs `pi -p` isolated in an empty temporary directory with tools, extensions, sessions, and thinking disabled. Choose a fast, lightweight model (such as Haiku, Flash, or mini) to keep latency and quota usage low. If `pi` is outside `PATH`, set `LITEPASEO_PI_PATH` (preserved by `litepaseo service install`).

Use **Test** in Settings to verify either backend.

## Instance name

Set **Settings → Instance → Instance name** to distinguish multiple LitePaseo servers. The name appears in browser tabs and the sign-in screen, and updates connected pages immediately. Clear the name to restore **LitePaseo**.

## Everyday commands & autostart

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

## Configuration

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
| `push-subject` | `mailto:litepaseo@example.com` | Contact for push services | `LITEPASEO_PUSH_SUBJECT` |
| `compression` | `on` | Compress API responses and live streams (`on` or `off`) | `LITEPASEO_COMPRESSION` |

An environment variable, when set, wins over the saved value for that run. `LITEPASEO_HOME` (default `~/.litepaseo`) chooses the data directory itself, so it is only an environment variable.

**`push-subject`** is the signed contact address LitePaseo includes when handing a notification to Apple, Google, or Mozilla. It is never shown to users or emailed, and can be any `mailto:` address or `https://` URL you control (such as your console address). Replace the placeholder default with a real one; Apple is the strictest about this value.

LitePaseo's data directory contains credentials and settings. Conversation history stays on your daemons, and drafts stay in browser storage.

## Backups, upgrades & troubleshooting

Run `litepaseo backup /path/to/new-backup-directory` before upgrading; the destination must not exist. Keep backups private because they include credentials. Use `litepaseo help restore` for recovery instructions.

Upgrade with `npm install --global litepaseo`, then run `litepaseo restart` (or `litepaseo service restart` for an OS-managed installation). After an upgrade, open browser tabs offer a one-click reload banner.

Conversations taking longer than 3 seconds are logged without content (`litepaseo logs -n 2000 | grep timeline_slow`). See [Troubleshooting](troubleshooting.md) for timeline latency breakdown fields, proxy SSE buffering, Web Push browser fixes, and Paseo 0.19 relay E2EE / host key diagnostics.

## Run from source

From a checkout of this repository:

```sh
npm ci
npm run build
node dist/server/cli.mjs start
node dist/server/cli.mjs token
```

For frontend development, run `node dist/server/cli.mjs serve` and `npm run dev` in separate terminals. The development proxy targets port 8787.

To test a local npm installation (`npm pack` runs the build automatically via `prepack`):

```sh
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
