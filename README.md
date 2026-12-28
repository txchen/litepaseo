<p align="center">
  <img src="public/icons/mark.svg" width="60" height="60" alt="LitePaseo" />
</p>

<h1 align="center">LitePaseo</h1>

<p align="center">
  <strong>A fast, self-hosted web console—and cross-host Bot coordinator—for your Paseo agents.</strong>
</p>

<p align="center">
  Supports Paseo daemons up to <strong>0.21.6</strong> · Requires <strong>Node.js 24.11+</strong> · <strong>MITNC-1.0</strong>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MITNC--1.0-red.svg" alt="License: MITNC-1.0" /></a>
  <a href="https://github.com/delip/declauded"><img src="https://raw.githubusercontent.com/delip/declauded/main/declauded.svg" alt="declauded" /></a>
</p>

<p align="center">
  <a href="#litepaseo-bot">Bot Coordinator</a> ·
  <a href="#interactive-ui-in-chat">Interactive UI</a> ·
  <a href="#why-litepaseo">Benchmarks</a> ·
  <a href="#install-and-start">Install</a> ·
  <a href="docs/bot.md">Bot Guide</a> ·
  <a href="docs/guide.md">Full Guide</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/readme-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="docs/images/readme-light.png" />
  <img src="docs/images/readme-dark.png" alt="LitePaseo showing multi-host workspaces, syntax-highlighted code with wrap/copy actions, usage indicators, and model, thinking, and access controls in the composer." width="1280" />
</picture>

*Multi-host workspaces, Bot & Tasks navigation, usage summary, and full agent controls in one lightweight console. Shown with demo data.*

---

## LitePaseo Bot

Coordinate work across every Paseo machine you own from **one top-level Bot workspace**—without installing Paseo daemon plugins, exposing inbound ports, or connecting external chat apps.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/readme-bot-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="docs/images/readme-bot-light.png" />
  <img src="docs/images/readme-bot-dark.png" alt="LitePaseo Bot coordinating parallel Linux and macOS test runs across two Paseo hosts, with the Waiting status bar above chat and the Dispatched panel on the right." width="1280" />
</picture>

- **Cross-host star hub**: Run Bot on any connected Paseo host (`0.21.6+`) using your existing subscriptions (Codex, Pi, Claude Code, Antigravity, and more). Dispatch parallel workers to Linux, macOS, or remote servers—and even create or clone new Paseo projects remotely—even when daemons cannot reach each other directly.
- **Equal threads & live waiting status**: Isolate topics across pinned and recent Bot threads while sharing one knowledge repository. Threads show live **Waiting on N agents** bars and status dots while remote workers run, with one-click jump into ordinary project workspaces and a **`← Bot`** return breadcrumb.
- **Multi-file Git knowledge repo**: Auto-initialized in `~/.litepaseo-bot` (`AGENTS.md`, auto-synced multi-host `projects.md`, `workflows/`, `projects/`, `tasks/`, `templates/`, `skills/`), browsable and editable inline with Git history and diffs—or point directly at your existing control-center repo.
- **Chat-configurable schedules**: Create DST-safe cron automations from the **Schedules** tab or directly in chat, targeting a dedicated `⏰` thread, an existing thread, or a fresh thread per run.
- **Quiet notifications by default**: Delegated worker turn finishes and errors stay quiet while an outer Bot or Paseo coordinator is waiting—you get one summary push from the outermost thread, while `needs_input` permission prompts still alert immediately and deep-link straight to the right thread on mobile PWA. **[Read the Bot Guide →](docs/bot.md)**

---

## Interactive UI in chat

Let agents answer with live calculators, parameter tuners, clickable SVG architecture diagrams, and simulators—**self-contained inside LitePaseo with zero Paseo daemon plugins required**.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/readme-genui-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="docs/images/readme-genui-light.png" />
  <img src="docs/images/readme-genui-dark.png" alt="An interactive Token Bucket Rate Limiter card rendered inline inside a LitePaseo conversation, with sliders, live metrics, and Draft/Send actions." width="1280" />
</picture>

- **Zero permanent context tax**: Type `/ui <request>` in any thread on demand, or toggle **Interactive UI** for new sessions.
- **Built-in templates**: Compact JSON powers image galleries and comparisons, choice pickers, sortable metrics and phased plans. Use `lp-image://` for local raster images, never base64.
- **Custom HTML**: Runs in an opaque-origin `<iframe>` (`/__genui-sandbox`) with strict CSP (`connect-src 'none'`), automatic light/dark theme sync, pre-styled controls and layout classes, and a private `MessageChannel` bridge.
- **Safe round-trip to chat**: Views can prefill your composer (`draft`) or propose a reply (`send`, gated on real user clicks and a confirmation dialog focused on **Cancel**). **[Interactive UI details →](docs/guide.md#interactive-ui-app--ui)**

---

## Why LitePaseo?

An agent dashboard stays open all day. In our local benchmark against the **official Paseo web UI**:

| Resource | LitePaseo used |
| --- | --- |
| Browser CPU | **91–95% less** across waiting and streaming scenarios |
| Browser memory | **55–73% less** sampled peak PSS |
| Compressed JS + CSS | **94% less** — 235 KiB vs. 3,764 KiB |

Browser streams carry only changed rows, idle sessions stop polling, heavy views (Bot, Tasks, Interactive UI, terminals) load lazily, and everything ships in one npm package with SQLite built in. **[Benchmark & methodology →](docs/performance-plan.md)**

---

## Built for everyday agent work

| Area | What's included |
| --- | --- |
| **Multi-host console** | Connect multiple Paseo daemons (direct, pairing offer, SSH), drag-and-drop **Tasks** with live Bot & agent status, **Command Center (`Cmd/Ctrl+K`)**, archived workspace & agent search/restore, conversation forking, CLI session import, and cross-host quota forecasts. |
| **Fast reading & composer** | Instant thread switching with preserved scroll anchors, mid-chat provider switching, cross-provider Model Picker (`Cmd/Ctrl+/`), Agent Profiles, native message queues / Steer / Interrupt, Rewind, prompt outline, selection quotes, and auto-resized image/file attachments. |
| **Code, Git & terminals** | Diff / commit / PR **Changes** panel with inline review comments, searchable **Files** viewer, xterm terminals, and `paseo.json` script runner with public HTTPS tunnels. |
| **Mobile PWA, Voice & AI helper** | Installable PWA with per-device Web Push & reliable deep links, centralized **Voice input** (Realtime / Whisper), **AI helper** (next-message suggestions & auto-title via OpenAI-compatible API or local Pi CLI), TOTP 2FA, and Cloudflare Access compatibility. |

See the **[Full Guide](docs/guide.md)** for the complete feature breakdown, Host Settings, and configuration reference.

---

## Install and start

### Desktop app (easiest local setup)

[LitePaseo Desktop](https://github.com/txchen/litepaseo-desktop) is a ~15 MB native launcher for Linux and macOS built with Go and [NSGo](https://nsgo.dev/)—no Electron, `sudo`, or manual `npm install`:

```sh
curl -fsSL https://github.com/txchen/litepaseo-desktop/releases/latest/download/install.sh | bash
```

### npm and background service (recommended for always-on or multi-device access)

```sh
npm install --global litepaseo
litepaseo start
litepaseo token
```

1. Open **http://127.0.0.1:8787** and sign in with the token from `litepaseo token`.
2. Open **Hosts** and connect your Paseo daemons (URL, pairing offer, or SSH).
3. For phone or remote access, put **Cloudflare Tunnel** + **Cloudflare Access** in front of `http://127.0.0.1:8787` ([setup guide](docs/cloudflare-access.md)).

<details>
<summary><strong>Everyday CLI commands, autostart & running from source</strong></summary>

```sh
litepaseo status                  # state, address, uptime, processes
litepaseo restart                 # restart after an upgrade
litepaseo logs -f                 # follow logs
litepaseo config                  # view or change port, bind, push-subject, compression
litepaseo service install         # install systemd (Linux) or LaunchAgent (macOS)
```

Run from a local checkout:

```sh
npm ci && npm run build
node dist/server/cli.mjs start
node dist/server/cli.mjs token
```

</details>

---

## How it fits together

```text
Browser / Mobile PWA (Vue 3 · Bot · Tasks · Interactive ```app views)
        │  HTTP + Server-Sent Events + Web Push
        ▼
LitePaseo server (Node.js + Hono + SQLite · Bot bridge & scheduler)
        │  Official Paseo SDK (lean client)
        ├── Paseo daemon · machine A (projects + optional Bot host)
        └── Paseo daemon · machine B (projects & remote workers)
```

## Documentation

- **[LitePaseo Bot Guide](docs/bot.md)** — cross-host coordinator setup, multi-file knowledge repo, parallel dispatch, schedules, and security boundaries.
- **[Full Guide](docs/guide.md)** — Interactive UI, Host Settings, Voice input, AI helper, Push notifications, and CLI configuration.
- **[Cloudflare Access Setup](docs/cloudflare-access.md)** — securing remote and mobile PWA access.
- **[Provider Message Delivery](docs/provider-message-delivery.md)** — Queue, Steer, and Interrupt support by provider.
- **[Performance Comparison](docs/performance-plan.md)** — benchmarks vs. official Paseo web UI.
- **[Troubleshooting](docs/troubleshooting.md)** — timeline diagnostics, SSE proxy buffering, Web Push fixes, and Relay E2EE errors.

## License

[MITNC-1.0](LICENSE) (`LicenseRef-MITNC-1.0`).
