<img src="public/icons/mark.svg" width="56" height="56" alt="" />

# LitePaseo

**Your Paseo agents, in a lighter web UI.**

A fast, resource-conscious web console for your existing Paseo daemons—manage coding agents across machines, render sandboxed interactive UIs in chat, switch providers mid-conversation, review Git diffs, and respond from desktop or mobile without keeping your browser busy.

Supports Paseo daemons up to **0.21.1** · Requires **Node.js 24.11+**

[Install](#install-and-start) · [Interactive UI](#interactive-ui-in-chat) · [Why LitePaseo](#why-litepaseo) · [Highlights](#highlights) · [Full Guide](docs/guide.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/readme-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="docs/images/readme-light.png" />
  <img src="docs/images/readme-dark.png" alt="LitePaseo showing agent conversations grouped by workspace, syntax-highlighted code with wrap/copy actions, usage indicators, and model, thinking, and access controls in the composer." width="1280" />
</picture>

*Workspaces, conversations, usage summary, and agent controls in one view. Shown with demo data.*

---

## Interactive UI in chat

Let agents answer with live calculators, parameter tuners, clickable SVG architecture diagrams, and simulators—**self-contained inside LitePaseo with zero Paseo daemon plugins required**.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/readme-genui-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="docs/images/readme-genui-light.png" />
  <img src="docs/images/readme-genui-dark.png" alt="An interactive Token Bucket Rate Limiter card rendered inline inside a LitePaseo conversation, with sliders, live metrics, and Draft/Send actions." width="1280" />
</picture>

- **Zero permanent context tax**: type `/ui <request>` in any existing thread to enable interactive ```` ```app ```` views on demand (the instruction block folds automatically), or toggle **Interactive UI** when starting a new session (~170 tokens).
- **Hardened offline sandbox**: runs in an opaque-origin `<iframe>` (`/__genui-sandbox`) with strict CSP (`connect-src 'none'`), automatic light/dark theme sync, lazy loading (~3.6 kB gzip), and a private `MessageChannel` bridge.
- **Safe round-trip to chat**: views can fill your composer (`draft`) or propose a reply (`send`, guarded by real user clicks and a confirmation dialog focused on **Cancel**). [Read the Interactive UI details →](docs/guide.md#interactive-ui-app--ui)

---

## Why LitePaseo?

An agent dashboard often stays open all day. In our historical local comparison against the **official Paseo 0.15.4 web UI** (measured Nov 2026):

| Resource | LitePaseo used |
| --- | --- |
| Browser CPU | **91–95% less** across waiting and streaming scenarios |
| Browser memory | **55–73% less** sampled peak PSS |
| Compressed JS + CSS | **92% less** — 290 KiB vs. 3,764 KiB |

Browser streams carry only changed rows (or clean resets), idle conversations stop polling the daemon, rendered history stays bounded, and everything ships in one npm package with no separate database to deploy. **[Full benchmark & methodology →](docs/performance-plan.md)**

---

## Highlights

- **Multi-host workspaces & live boards**: connect multiple Paseo daemons, pin projects, label and batch-archive workspaces (with Undo & dirty-worktree protection), import CLI sessions, fork conversations, and track agents on the live **Kanban Board** or **Command Center (`Cmd/Ctrl+K`)**.
- **Rich reading & structured cards**: instant switching with preserved scroll anchors, selection quote bar, Markdown table GFM/PNG export, zoomable image gallery, grouped tool calls with **Block Details**, live Todo checklists, and read-only subagent views.
- **Model Picker, provider switching & native queues**: searchable cross-provider model picker (`Cmd/Ctrl+/`), one-tap Agent Profiles, **mid-chat provider switching** on Paseo 0.19, host-native persistent message queues (with server fallback), Steer/Interrupt, and Rewind.
- **Git, files, terminals & tunnels**: full diff/commit/PR **Changes** panel with inline review comments, searchable **Files** viewer, xterm terminals, and `paseo.json` script runner with public HTTPS tunnel sharing.
- **Host settings, usage & mobile PWA**: full Host Settings (Agent tools, providers, profiles, Plugin Gallery & Scorecards, Tailscale, connected devices), cross-host usage & quota forecasts, installable PWA with per-device Web Push, plus centralized **Voice input** and **AI helper** (next-message suggestions & auto-title via OpenAI-compatible API or local Pi CLI).

<details>
<summary><strong>Full feature breakdown</strong></summary>

- **Workspaces & Sessions**: multi-session agent tabs, git worktrees (new branch, existing branch, PR, existing worktree), GitHub clone, CLI session import (`newWorkspace`), conversation forking, archived workspace restore, and built-in Markdown Task Board.
- **Reading & Appearance**: full-history on-demand paging, prompt outline rail, conversation search, desktop link hover previews, customizable width/font/density, themes, and color palettes.
- **Composer**: `/` commands & skills autocomplete (including `/ui`), `@` workspace file mentions, prompt history (`↑`/`↓`), collapsible long pastes, and auto-resized image/file attachments.
- **Security**: access token auth, optional TOTP two-factor sign-in, device revocation, strict CSP with hashed inline boot script, and Cloudflare Access compatibility.

</details>

---

## Install and start

### Desktop app (easiest local setup)

[LitePaseo Desktop](https://github.com/txchen/litepaseo-desktop) is a ~15 MB native launcher for Linux and macOS built with Go and [NSGo](https://nsgo.dev/). Install it in user space—no Electron, `sudo`, or manual `npm install`:

```sh
curl -fsSL https://github.com/txchen/litepaseo-desktop/releases/latest/download/install.sh | bash
```

The launcher sets up Node.js 24 and protocol-compatible versions of `litepaseo` and `@getpaseo/cli` automatically. It opens LitePaseo in an `--app` window using your existing Chrome or Chromium and stops the services it started when you quit.

### npm and service (recommended for always-on or multi-device access)

Use this setup to keep LitePaseo running on one machine and access it from a desktop, laptop, or phone. For autostart, run `litepaseo service install`.

```sh
npm install --global litepaseo
litepaseo start
litepaseo token
```

1. Open **http://127.0.0.1:8787** and sign in with the token from `litepaseo token`.
2. Open **Hosts** and connect your Paseo daemon (URL, pairing offer, or SSH).
3. For phone or remote access, put **Cloudflare Tunnel** + **Cloudflare Access** in front of `http://127.0.0.1:8787` ([remote access guide](docs/cloudflare-access.md)).

<details>
<summary><strong>Everyday commands, autostart & running from source</strong></summary>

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

See the **[Full Guide](docs/guide.md#everyday-commands--autostart)** for all CLI commands, backups, upgrades, and development commands.

</details>

---

## How it fits together

```text
Browser / PWA (Vue 3 + Markstream + sandboxed ```app views)
        │  HTTP + Server-Sent Events
        ▼
LitePaseo server (Node.js + Hono + SQLite)
        │  Official Paseo SDK (lean client)
        ├── Paseo daemon · machine A
        └── Paseo daemon · machine B
```

## Documentation

- **[Full Guide](docs/guide.md)** — Interactive UI, Host Settings, Voice input, AI helper (suggestions & auto-title), Push notifications, CLI & configuration.
- **[Troubleshooting](docs/troubleshooting.md)** — slow timeline diagnostics, proxy SSE buffering, Web Push fixes, and Paseo 0.19 relay E2EE errors.
- **[Cloudflare Access Setup](docs/cloudflare-access.md)** — securing remote and mobile access.
- **[Provider Message Delivery](docs/provider-message-delivery.md)** — Queue, Steer, and Interrupt support by provider.
- **[Performance Comparison](docs/performance-plan.md)** — benchmarks vs. official Paseo web UI.

## License

[MIT](LICENSE).
