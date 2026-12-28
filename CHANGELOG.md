# Changelog

## 0.29.0

- **Built-in interactive `app` templates (`GenUiTemplate.vue`, `genui-templates.ts`)**:
  - Agents can now send compact JSON instead of writing HTML and JavaScript for four common views: `gallery` for zoomable image reviews and comparisons, `choices` for single or multiple selections, `metrics` for KPIs, bars and sortable tables, and `steps` for expandable plans.
  - Templates load on demand, use authenticated `lp-image://` images and share the existing **Confirm** and **Draft only** send policies. Invalid specs show a notice with a source toggle.
- **Less boilerplate for custom views (`genui-sandbox.ts`, `genui-prompt.ts`)**:
  - Raw HTML cards get themed controls and low-specificity `.card`, `.row`, `.grid`, `.pill`, `.primary` and `.muted` styles. The offline sandbox policy is unchanged.
  - Updated `/ui` and saved GenUI instructions to v3, preferring Markdown for static content, templates for common interactions and raw HTML for custom visuals.

## 0.28.4

- **Local images in interactive `app` cards (`GenUiCard.vue`, `genui-images.ts`, `genui-sandbox.ts`)**:
  - Use quoted `lp-image:///tmp/cover.png` or `lp-image://docs/cover.jpg` paths in HTML and JavaScript galleries instead of embedding base64 raster images. Absolute paths resolve on the agent’s host and relative paths use its working directory.
  - LitePaseo fetches up to 16 distinct images through the authenticated image proxy and passes them to the card over its private `MessageChannel`. The sandbox stays offline (`connect-src 'none'`), and a missing image doesn’t prevent the rest of a gallery from loading.
  - Updated GenUI and `/ui` instructions to prohibit base64 raster inlining. Cards preserve lazy loading and their collapsed, code, or paused state when streaming ends or the agent context changes.

## 0.28.3

- **On-demand Lazy-Loaded Diagnostics Panel (`GET /api/diagnostics`, `DiagnosticsDialog.vue`, `HostsPage.vue`)**:
  - Added a bounded in-memory ring buffer (`SlowOpenBuffer`, last 20 entries) capturing recent `timeline_slow` and `timeline_slow_client` events alongside existing service logging, plus active directory SSE stream and timeline view/watcher summary metrics and host connection/reconnect-backoff status on an authenticated, secret-free `GET /api/diagnostics` endpoint.
  - Added a lazy-loaded native `<dialog>` **Diagnostics** modal accessible from **Hosts** (`defineAsyncComponent`, zero impact on initial boot bundle, no background polling) with manual **Refresh**, **Copy JSON**, and a container-responsive slow-open timings table.

## 0.28.2

- **Reorderable Bot Thread Folders (`BotThreadList.vue`, `BotFolderMenu.vue`, `POST /api/bot/folders/reorder`)**:
  - Added drag-and-drop folder reordering on desktop (with clear top/bottom insertion indicators, separate from dragging threads into folders) plus **`Move up`** / **`Move down`** actions in each folder's `⋯` / right-click menu, persisted in SQLite (`bot_folders.sort_order`) and synced live over `/api/bot/stream`.

## 0.28.1

- **Live remote worker penetration for `/btw` (`src/server/btw.ts`, `src/server/suggestion-routes.ts`, `src/web/BtwCard.vue`)**:
  - `/btw` now fetches live runtime telemetry in parallel with the conversation timeline: current agent status/elapsed time/context/pending permissions, plus live status and recent tail activity (preserving the tail of shell/sub-agent logs where latest test progress and errors appear) for active/unresolved dispatched remote Bot workers and delegated child agents across all connected Paseo hosts.
  - Strictly bounds settled dispatches to a 15-minute recency window (never scraping old reused sessions), gates live telemetry on `hostState === "connected"` so offline hosts report clearly as offline/stale, and displays a subtle **`N live worker(s)`** indicator in `BtwCard`.
- **Unified single-dimension preset thread markers (`src/web/thread-markers.ts`, `ThreadMenu.vue`, `BotThreadMenu.vue`, `SessionList.vue`, `Sidebar.vue`, `BotThreadList.vue`)**:
  - Replaced multi-label modals (`LabelsDialog.vue`) across **both Project threads and Bot threads** with a unified, single-click **`Mark as ▸`** submenu offering built-in presets (**Pending**, **Urgent**, **Review**, **Blocked**, **Later**, and **None**) while preserving existing host label names and colors.
  - Each thread renders at most one crisp color-coded marker pill; Bot threads also surface a **`Marked`** quick-filter tab alongside **`All`** and **`Active`**, and Command Center (`⌘K`) supports quick **`Mark workspace`** actions.

## 0.28.0

- **Single-level Bot Thread Folders (`BotThreadList.vue`, SQLite schema v4)**:
  - Added collapsible single-level **Folders** for organizing Bot threads (`bot_folders` table + `bot_threads.folder_id`, with live SSE sync on `/api/bot/stream` and v4 backup validation): create, rename, and delete folders (deleting a folder safely unfiles its threads without deleting them), create new threads directly inside a folder (`+`), move threads via the **`Move to folder ▸`** context submenu or desktop **drag-and-drop**, and see collapsed status dots when any thread inside a folded folder needs attention, is running, or has unread replies.
  - Decluttered the Bot thread sidebar by replacing inline multi-label pills and batch-select chrome with a clean **`All | Active`** quick filter strip, persisted **`Folders | Status`** grouping, an optional collapsible **`⏰ Scheduled`** section, and server-side SQL search (`?q=`) in the **Archived** drawer.
- **Ephemeral `/btw` side questions (`BtwCard.vue`, `src/server/btw.ts`)**:
  - Added `/btw <question>` slash command across ordinary and Bot conversations (including while the main agent is actively running) to ask quick side questions without interrupting the turn or polluting the main agent's context.
  - Streams Markdown answers via SSE from the configured **AI helper** (OpenAI-compatible API or local Pi CLI, with an optional **`/btw model`** override in **Settings → AI helper**), reading recent timeline messages plus concise tool summaries, with in-card ephemeral follow-ups, **Stop**, **Copy**, **To composer**, and `Esc` dismissal.

## 0.27.5

- Clarified pre-reply auto-compact cards (`BotEventCard.vue`) to show **`from 165k`** instead of `165k / 1.0M` before the next model reply reports the post-compaction size (`165k → 38k · −77%`), and made `BotAutoCompactor`'s `contextAfter` backfill survive server restarts.

## 0.27.4

- **Scrollable mobile permission / question cards**: Wrapped `PermissionForm` question/detail content in a touch-scrollable `.permission-body` (`max-height: 56dvh` on mobile, `min(60dvh, 520px)` on desktop, with `.permission-stack` bounding multiple pending permissions) so multi-question prompts never clip offscreen and the **Deny** / **Allow / submit** buttons stay pinned and reachable at the bottom.
- **Fixed mobile Text size scaling**: Added `-webkit-text-size-adjust: 100%` to prevent iOS Safari text inflation, removed the mobile `+1.5px` floor that prevented **Small** from shrinking on phones, and wired mobile body, permission/question forms, tool summaries, and reasoning lines to `--chat-font-size` (`13px` / `14.5px` / `16px`) while preserving `16px` form inputs to prevent iOS focus zoom.

## 0.27.3

- **Actionable telemetry on Bot auto-compact & scheduled cards**:
  - Removed the hardcoded default auto-compact prompt boilerplate from `BotEventCard` (only manual `/compact <focus>` keeps a collapsible **Focus** disclosure).
  - Persisted per-thread compaction telemetry (`BotCompactionRecord`: `contextBefore`, `contextMax`, `threshold`, `contextAfter`, `startedAt`, `completedAt`) in `BotAutoCompactor` (including automatic `contextAfter` backfill on the next reply and restart-safe dedup) and surfaced **before → after token counts (`165k → 38k`), `% saved` (`−77%`), trigger limit (`limit 160k`), and real compaction duration (`1m 14s`)** directly on the compact card.
  - Added run duration and 2-line prompt previews on **Scheduled** event cards.

## 0.27.2

- **Distinct system event cards for Bot auto-compact and scheduled runs (`BotEventCard.vue`)**:
  - Replaced plain right-aligned user bubbles for `/compact` (auto and manual) with a compact full-width maintenance bar (`System · Auto-compacted context` / `Auto-compacting context…`) with collapsible `Details`, absorbing the immediately following Paseo `compaction` divider row to eliminate duplicate lines.
  - Added `GET /api/bot/threads/:ws/schedule-runs` and `lp-schedule:` message ID tagging so both historical and new `BotScheduler` runs/check-ins render as full-width **Scheduled** event cards showing schedule name, cadence (`One-time` / `Every 30m` / cron), outcome status pill, and a 1-line collapsible prompt preview—clearly separated from human user chat bubbles.
  - Tightened `DispatchCard` check-in spacing and simplified `/compact` entries in `ChatOutline.vue` (`Auto-compact` / `Compact context`).

## 0.27.1

- Updated the composer context-window gauge (`AgentControls.vue`, `ConversationView.vue`, `isContextCompacted`) to display an empty ring with **Compacted** (and a tooltip noting the prior usage until the next reply refreshes live metrics) whenever a conversation's latest timeline tail completed a context compaction with no subsequent model step yet, eliminating stale high-percentage readings on adapters such as Paseo's Pi provider.

## 0.27.0

- **Automatic Bot thread context compaction (`BotAutoCompactor`)**:
  - Added configurable `autoCompactTokens` on Bot settings (`src/shared/wire.ts`, `src/server/bot-compactor.ts`, `src/web/BotOnboarding.vue`), defaulting to **160K tokens** and capped at **72% of each model's context window** (with `Off`, `120K`, `160K`, and `240K` presets in **Bot settings**), preventing 1M-window coordinator sessions from accumulating runaway prompt-cache read costs.
  - Triggers only when a Bot thread is idle with no pending permissions or queued messages (local `ServerSendQueue` or host queue), probes provider `/compact` support via `listCommands` (excluding skills), enforces cooldown + 30K hysteresis (with exponential backoff on transient send errors), preserves active dispatch/decision context via targeted `/compact` instructions, preserves preceding `turn-done` push notifications across active-device grace/cooldown windows, and keeps next-message suggestions intact after trailing `/compact` turns.
- **Smart zero-token server-side `check_in` monitoring**:
  - Upgraded `BotDispatcher` `--check-in` (`src/server/bot-dispatcher.ts`) to inspect worker health on the server with zero LLM tokens: active workers making recent timeline progress with no errors, permission prompts, or context pressure silently skip waking the coordinator (showing `healthy Xm ago` in `BotDispatchedPanel.vue`) up to a 60m–2h safety ceiling (`periodic`), while anomalies (`error`, `needs_input`, `context_high` ≥70%, `stalled`, `offline`) wake the coordinator immediately with `checkInReason` badges on `DispatchEventCard`.
- **Enriched `lpbot.mjs event <id>`, `lpbot.mjs dispatches`, and leaner Bot coordination guidance**:
  - Enriched `lpbot.mjs event <id>` (`src/server/bot-commands.ts`) with live target metrics (`contextUsed`, `contextMax`, `activityAt`, `pendingPermissions`, `lastError`) and bounded `untrustedRecentActivity` (last 8 entries including `tool_call` names/statuses and `error` messages, with `file://` attachments stripped) for check-ins, failures, and uncertain outcomes—eliminating redundant follow-up `lpbot.mjs activity` / `status` turns.
  - Added `lpbot.mjs dispatches [--project <name>] [--active] [--all-threads] [--limit 20]` to query authoritative dispatch history directly from SQLite, and updated `BOT_COORDINATOR_GUIDE` and `BotRepo` presets to reserve Markdown note updates and commits for coherent milestones and handoffs.

## 0.26.2

- Widened the transparent-track custom scrollbar (`src/web/styles/base.css`) from `8px` to `10px` (6px visible pill thumb with 2px transparent inset) for easier mouse grabbing while staying subtle across all light and dark themes.

## 0.26.1

- **Distinct session names when Bot dispatches into an existing workspace**:
  - Stopped `lpbot.mjs dispatch --workspace <id>` from copying the workspace's name into `agent.title` when `--title` is omitted (`src/server/bot-commands.ts`), so Paseo daemon auto-titles each new session independently from its prompt instead of giving every tab in that workspace the same name (the Bot dispatch record still falls back to the workspace/project name as a display label).
  - Updated `BOT_COORDINATOR_GUIDE` and `lpbot.mjs dispatch --help` to guide Bot coordinators to pass a short task-specific `--title` whenever dispatching (especially with `--workspace`).
- **Transparent-track themed scrollbars**:
  - Styled scrollbars globally (`src/web/styles/base.css`) with transparent tracks and subtle theme-matched pill thumbs across Chromium/WebKit and Firefox, eliminating bright white default scrollbar gutters against warm light themes and dark themes.

## 0.26.0

- **12 curated eye-comfortable themes (6 Light + 6 Dark)**:
  - Replaced the accent-only `Colour` setting with independent **Light theme** and **Dark theme** selectors (`System` automatically switches between your chosen light and dark themes), each previewed with a miniature UI swatch and roving keyboard navigation in **Settings → Appearance**.
  - **Light themes**: **Warm Paper** (new default—soft `#f5f2eb` paper canvas with `#3a3732` charcoal ink at ~10.6:1 contrast and low-glare pigment syntax highlighting), **Soft Parchment**, **Everforest Light**, **Rosé Pine Dawn**, **Soft Mist**, and **Crisp**.
  - **Dark themes**: **One Dark** (default), **Warm Dusk**, **Everforest Dark**, **Nordic Slate**, **Catppuccin Frappé**, and **Graphite**.
  - Updated `TerminalPanel.vue` and `GenUiCard.vue` to follow the active theme preset dynamically, and updated the README screenshots and `index.html` light `theme-color` to match.
- **Replaced `markstream-vue` with `marked` + block-level memoized Markdown rendering**:
  - Removed `markstream-vue` (and 18 transitive packages) in favor of `marked` with a block-level memoized Vue renderer (`src/web/markdown-blocks.ts`, `src/web/MarkdownMessage.vue`) that preserves settled paragraph/table/blockquote DOM nodes while streaming, strictly escapes raw HTML (including `inRawBlock` / `inLink` tokenizer hardening) and allowlists safe link/image schemes, wraps GFM tables in `.table-wrap`, and lazily loads `CodeBlock.vue` + `highlight.js` with a synchronous `<pre>` fallback.
  - Reduced conversation page compressed JS + CSS from **290 KiB → 235 KiB** (**94% less** than Paseo web, or **201 KiB** for plain-text conversations without code blocks) and decoded source from **1.08 MiB → 0.86 MiB** (**96% less**).
  - Fixed **Settings → Text size** (`Small / Default / Large`) not scaling assistant Markdown replies (previously locked to `1rem` by `markstream-vue`'s stylesheet) so user bubbles and assistant messages now scale together across desktop and mobile.

## 0.25.0

- **Server-authoritative Bot dispatch events & short wake-ups** (SQLite schema v3, automatic pre-migration snapshot):
  - Replaced large inline worker-report callback prompts with concise `[LitePaseo Dispatch Event]` wake-up notices that direct Bot coordinators to inspect authoritative settlement/check-in snapshots via `node .local/bin/lpbot.mjs event <id>` (strictly scoped to the calling `(botHostId, botWorkspaceId, botAgentId)` and repeatable/idempotent).
  - Persisted structured `bot_dispatch_events` records atomically inside settlement and check-in transactions (preserving all attempts in coalesced multi-attempt settlements) with bounded retention and backup/restore validation.
  - Updated `DispatchCard` / `DispatchEventCard` to verify `user_message` dispatch cards against server events via `(eventId, messageId)` + origin and lazy-load untrusted worker report excerpts on demand (`GET /api/bot/events/:id`); legacy or unverified text-only callback messages render explicitly as **Historical / Unverified**.
- **Assistant protocol quarantine & full-pipeline next-suggestion hygiene**:
  - Added a shared dispatch protocol recognizer (`src/shared/dispatch-protocol.ts`) that quarantines standalone embedded `[LitePaseo Dispatch ...]` blocks inside Bot `assistant_message` replies behind a collapsed warning disclosure (leaving fenced code, blockquotes, and casual mentions untouched, and excluding quarantined blocks from TurnFooter copy).
  - Hardened both client and server `next-suggestion` (plus legacy `PluginRow` suggestions) to strip embedded assistant protocol blocks before context trimming, return empty for pure-protocol tails without falling back to stale replies, and reject any generated suggestion containing dispatch protocol headers or report delimiters.

## 0.24.4

- Fixed next-message suggestions being disabled on Bot threads whose latest turn was a `[LitePaseo Dispatch Update]` or `[LitePaseo Dispatch Check-in]` callback: `useNextSuggestion` now omits only the raw system callback `user_message` while keeping and collapsing consecutive Bot assistant summaries so suggestions stay active after worker updates without leaking callback headers.

## 0.24.3

- Redesigned native next-message suggestions ("auto reply") into a single composer-only surface with instant cache reuse:
  - Removed the duplicate `.row-suggestion` block from the bottom of the message timeline (preserving legacy daemon `next-input` plugin rows in `PluginRow.vue`).
  - On desktop, suggestions now appear exclusively as italic, subtly accent-tinted placeholder text inside the composer with a `Tab` keycap button and one-click **Send** icon (hidden for risky suggestions); on touch devices, a compact rounded suggestion pill above the input lets you tap the text to edit or tap **Send**.
  - Unified per-agent suggestion caching in `useComposer` and verified against the open view's agent key and `seqEnd`, so switching threads renders cached suggestions at 0ms without the 600ms debounce pop-in and automatically clears stale suggestions when turns advance or the agent is running/dictating.
  - Filtered `[LitePaseo Dispatch Update]` and `[LitePaseo Dispatch Check-in]` system callbacks out of `/next-suggestion` context so Bot threads no longer suggest system callback headers as human replies.

## 0.24.2

- Fixed accidental switching of the **Projects** sidebar to **By status** when clicking the active-count badge inside the **Projects** tab; clicking anywhere on the **Projects** tab now preserves your current grouping mode (use View options or Command Center's **Show workspaces by status** to switch grouping explicitly).

## 0.24.1

- Instructed LitePaseo Bot coordinators (`BOT_COORDINATOR_GUIDE`, injected into Bot thread system prompts and new Bot repo templates) to keep coordinator context lean by delegating screenshot/visual inspection to worker sessions instead of reading raw PNGs or bulk images into coordinator threads, preventing long Bot threads from hitting proxy payload limits (e.g. HTTP 413).

## 0.24.0

- **Replaced the Board / Agent lanes view with a dedicated `Tasks` board**:
  - Removed the redundant live-agent lanes (`AgentBoard`) and renamed the top-level **Board** tab to **Tasks** (`Projects | Bot | Tasks`), removing all user-facing "Kanban" terminology.
  - Upgraded **Tasks** (`TasksPage.vue`, `TaskCard.vue`) with HTML5 drag-and-drop across **Backlog / Todo / Doing / Done** and within-column reordering (plus keyboard/touch **Move up / Move down** buttons inside `TaskDialog`), inline per-column quick-add, instant search + tag chip filters, cleaner cards without permanent dropdown clutter, and a collapsible / truncated **Done** column that still accepts drag-and-drop completions.
  - **Live Bot & Agent status on Task cards**: linked conversations and Bot threads now display live status pills (`Needs you` / `Needs input`, `Running` with resource-conscious 1s elapsed timer paused in hidden tabs, `Waiting · N`, `Failed`, `Unread`), workspace diff stats, and PR badges directly on task cards and inside `TaskDialog`.
  - **Bot-side reverse awareness of Tasks**: Bot threads linked to one or more tasks display a compact **Linked tasks** bar right below the chat header—click any task title to open `TaskDialog` inline without leaving Bot, or click **Done / Reopen** to update its status immediately.
  - **Quick jump to active workspaces by status**: clicking the active-count badge on the **Projects** sidebar tab (or running **Show workspaces by status** in Command Center) switches directly to `Projects` in **By status** view.
- Hardened Bot dispatch callback formatting by stripping raw `file://` image noise from worker reports and guarding against fabricated dispatch callback headers.

## 0.23.2

- Redesigned Bot `[LitePaseo Dispatch Update]` and `[LitePaseo Dispatch Check-in]` callback messages into dedicated full-width structured event cards (`DispatchCard.vue`) with semantic status accents, icon metadata chips (host/platform, branch, diff stats, PR status, copyable short agent ID), one-click **Open** navigation for host-verified live dispatches, Markdown-rendered worker reports with integrated folding previews, sibling active-dispatch pills, and concise Chat Outline previews.
- Hardened the built-in Markdown renderer (`src/web/markdown.ts`) against `$`-replacement expansion in list continuations, nested image placeholders in link attributes, and untrusted internal app/same-origin links inside foreign worker reports.

## 0.23.1

- Added `node .local/bin/lpbot.mjs board delete <id>` to permanently remove a Kanban Plan card and its comments without deleting linked conversations or Bot threads. Open boards update immediately. Bot guidance keeps **Done** as the default for finished work and reserves deletion for explicit user requests.

## 0.23.0

- **Bot `/learn`, AI Auto-title, and Fork**:
  - Added the Bot-only **`/learn`** slash command (composer autocomplete + folded `<system-notice kind="bot-learn">`) to distill repeatable workflows and pitfalls from a conversation into `~/.litepaseo-bot/skills/<name>.md`.
  - Added **Auto-title** (`POST /api/bot/threads/:ws/auto-title`, sharing LitePaseo's AI helper OpenAI / Pi CLI backend with 7-second **Undo**) and **Fork…** (`ForkBotThread.vue` using Paseo `buildAgentForkContext` text attachments) directly in the Bot thread menu.
- **Interval & one-time Bot Schedules + Stop**:
  - Extended `bot_schedules` (zero SQLite schema migration) to support **`@every <1m..30d>`** fixed intervals and **`@once <ISO | +relative>`** one-time runs (UI 3-way `Cron | Interval | Once` picker + `lpbot.mjs schedule create/update --every / --once`), **Stop active run** (`POST /api/bot/schedules/:id/stop` & `lpbot.mjs schedule stop`), and a 12-hour stale-run recovery safeguard.
- **Cross-host dispatch reliability & bridge upgrades (from real overnight runs)**:
  - Fixed Bot sidebar badge double-counting by counting active states **per Bot thread** instead of summing Bot agents + dispatched workers.
  - Coalesced duplicate `[LitePaseo Dispatch Update]` callbacks when multiple active dispatches on the same target agent settle together (while preserving `Notifier` delegation suppression for earlier rows in the batch) and fixed failed dispatches to preserve real `lastError` instead of trailing assistant text/images.
  - Added **`lpbot.mjs ls`** (registered-project-confined remote directory listing), **`--check-in <5m..6h>`** periodic progress check-ins for long-running workers (serialized per Bot agent, auto-cleaned on settlement), **`--prompt-file <path>`** (256 KiB streamed read), `dispatch --workspace` title inheritance, and stronger **Coordinator-only** rules in Bot prompts.
- **Bot Onboarding & Settings polish**:
  - Redesigned `BotOnboarding.vue` into aligned `.card` sections with proper `.switch` toggles, responsive 2-column agent pickers, loading indicators, automatic one-shot `/settings/providers/refresh` when a cold daemon initially returns an empty model list, and an explicit **Refresh** button.

## 0.22.5

- Deduplicated active Bot `waitingDispatches` per target agent in `use-bot-session.ts` so follow-up `send` prompts to an already-running worker no longer double-count in the **Waiting on N agents** bar, chips, or Bot thread `↗ N` badges.

## 0.22.4

- Prevented `.badge` pills (such as `Waiting · 1` in the chat header) from wrapping onto two lines or shrinking inside tight flex rows.
- Embedded the current server command catalog as a generated header comment in `.local/bin/lpbot.mjs` (hashed with the script body so upgrading LitePaseo automatically syncs newly added commands like `board` into existing Bot repositories).

## 0.22.3

- **Bot ↔ Kanban Plan integration**:
  - Upgraded the sidebar top switcher to 3 balanced tabs (**`Projects | Bot | Board`**), reclaiming a full sidebar row in Projects mode and making Kanban one tap away from both Projects and Bot without losing your active sidebar list.
  - Upgraded the **Kanban Plan** board to 4 columns (**`Backlog / Todo / Doing / Done`**) with per-card category **`tags`** (quick-add, `TaskDialog` tag editor, click-to-filter bar), live **`{ type: "board", board }`** SSE synchronization across all open browsers, **`botWorkspaceId`** linking with graceful unavailable/unlink handling, **Open in Bot**, and one-click **Start in Bot** (creates a linked Bot thread, moves the card to `Doing`, and prefills the composer without auto-sending).
  - Added Bot bridge commands **`lpbot.mjs board list|show|add|update|comment`** (supporting `--column`, `--tag`/`--tags`/`--clear-tags`, `--description -`, `--text -`/`--stdin`, `--link-current`, `--link-host`/`--link-agent`, `--unlink`, field-level validation errors, and intentionally excluding `board delete`).

## 0.22.2

- **Bot thread management upgrade**:
  - Added Paseo-backed **Labels** for Bot threads (`GET /api/bot/labels`, `POST /api/bot/threads/:ws/labels`, `DELETE /api/bot/labels/:name`) with colored label chips, click-to-filter, and the 10-color `Labels…` dialog (zero SQLite schema migration).
  - Added **last activity timestamps** (`relativeAge` with exact timestamp tooltips) on active and archived Bot threads, plus live **Mark read / Mark unread** (`/api/bot/threads/:ws/read` & `/unread`) with automatic workspace read-clearing when opening an unread thread.
  - Added Bot thread **search** (wired to `/` shortcut and `Escape` clear), **View options** (`Recent` / `Status` grouping, persistent **Hide done**, label filter pills), desktop **hover reply previews**, a floating **context menu** (`Pin`, `Rename…`, `Labels…`, `Mark read/unread`, `Select multiple`, `Archive`, `Delete`), hover quick-archive, and schedule-aware **multi-select batch archive**.

## 0.22.1

- Removed the redundant top instance-name header row from the sidebar (instance name still appears in browser tabs and the sign-in screen).

## 0.22.0

- **LitePaseo Bot (cross-host coordinator)**:
  - Added a top-of-sidebar **Projects | Bot** mode switch that turns the single left sidebar into a dedicated Bot workspace above all Paseo projects—keeping Bot threads isolated from ordinary Paseo lists (`background: true` + LitePaseo directory partitioning) while leaving dispatched workers as normal, visible Paseo workspaces.
  - Added **Enable Bot** onboarding for any connected Paseo `0.21.6+` host (supporting clean LitePaseo server machines with no local Paseo daemon), automatically scaffolding a multi-file Git knowledge repository in `~/.litepaseo-bot` (`AGENTS.md`, `projects.md` auto-synced across all connected hosts, `workflows/`, `projects/`, `tasks/`, `templates/`, `skills/`) or binding an existing portal directory in place.
  - Added an authenticated, zero-dependency file-mailbox bridge (`.local/bin/lpbot.mjs`) running over existing Paseo connections (no inbound ports, no daemon plugins, no remote CLI install, `HMAC-SHA256` cookie proofs never written to disk, and strict project-root confinement), enabling cross-host discovery, remote project creation/cloning (`add`/`create`/`clone`/`rename`), parallel multi-platform dispatch (e.g., Linux + macOS from one thread), sibling-aware completion callbacks, live **Waiting on N agents** status bars, a collapsible **Dispatched / Knowledge / Schedules** panel, and a **`← Bot`** return breadcrumb.
  - Added LitePaseo-managed **Bot Schedules** (`dedicated`, `thread`, and `new` target modes) with DST-safe 5-field cron evaluation, `UNIQUE(schedule_id, scheduled_for)` at-most-once claims, 5-minute missed-run grace, `max_runs` accounting, bound-thread archive/delete prompts, and chat-driven `lpbot.mjs schedule` commands.
  - Upgraded SQLite schema to `v2` (`bot_threads`, `bot_agent_tokens`, `bot_bridge_requests`, `bot_dispatches`, `bot_schedules`, `bot_schedule_runs`) while keeping `litepaseo restore` backwards-compatible with existing `v1` backups.
- **Quiet delegated notifications & reliable mobile PWA deep links**:
  - Automatically suppressed intermediate `turn-done` notifications on waiting coordinators (`waitingOn > 0` or active Bot dispatches) and suppressed `turn-done` / `turn-failed` pushes from child/worker turns driven by an active coordinator (covering native Paseo multi-level delegation and Bot dispatches), so only the outermost thread notifies while `needs_input` permission prompts still alert immediately.
  - Hardened mobile PWA notification taps (`public/sw.js` + `use-app-session.ts`) with per-tap Cache Storage handoff (`/__sw-pending-nav?id=...`), `focus()` fallback to `openWindow`, reconnect-safe `directorySynced` gating, and clean compact Back navigation.
- **Paseo 0.21.6 SDK & refreshed documentation**:
  - Updated `@getpaseo/client` and `@getpaseo/protocol` to `0.21.6`.
  - Refreshed `README.md` with light/dark Bot showcase screenshots and added the user-facing [LitePaseo Bot Guide](docs/bot.md).

## 0.21.0

- **Local Pi CLI backend for AI helper (suggestions & auto-title)**:
  - Upgraded **Settings → AI helper** to support both **OpenAI-compatible API** and **Local Pi CLI** (`pi -p`), letting users run next-message suggestions and on-demand AI session renaming without configuring a separate LLM API key.
  - Explicit opt-in discovery via `GET /api/next-suggestion/pi` probes local `pi` only when selecting or editing Pi, detects available models from `pi --list-models` grouped by provider, and supports custom model names and `LITEPASEO_PI_PATH` (preserved in systemd and macOS LaunchAgent service definitions).
  - Hardened subprocess execution in `src/server/pi-cli.ts`: fails closed unless mandatory isolation flags (`--print`/`-p`, `--no-session`, `--no-tools`, `--no-extensions`, `--system-prompt`, `--thinking`) are supported, runs in per-call empty temporary directories with `stdin` input, `PI_OFFLINE=1`, `LITEPASEO_*` env stripping, bounded concurrency & queue, process-group `SIGTERM → SIGKILL` cleanup, and categorized redacted errors.
- **Independent AI helper feature toggles**:
  - Split **Next-message suggestions** (automatic per-turn predictions) and **Auto-title sessions** (on-demand renaming) into independent switches in Settings, with full backwards compatibility for existing saved OpenAI API configurations and legacy partial updates.
  - Added shared-cache cancellation when all tabs disconnect or settings change, optimistic switch rollback on failed updates, and native-only suggestion clearing that leaves legacy daemon-plugin suggestions intact.

## 0.20.2

- **Local host setup**: Set `LITEPASEO_AUTO_LOCAL_HOST=127.0.0.1:<port>` to add a `Local` host at startup only when the host list is empty. Existing hosts are never changed.
- **Local browser sign-in**: Set `LITEPASEO_LOCAL_LOGIN=1` on a `127.0.0.1` bind to enable single-use, 30-second sign-in tickets through the private control socket. Tickets preserve existing sessions and cannot bypass two-factor authentication. Both local options are off by default.

## 0.20.1

- **On-demand Changes panel diffs**:
  - `ChangesPanel` now loads a lightweight file summary list first (`GET /api/hosts/:host/changes?summary=1`) and fetches each file's hunks lazily on expand (`?path=<file>`), backed by a short-lived BFF cache invalidated on commit, push, and base-branch changes.
  - Stripped unused daemon syntax-highlight `tokens` from `/changes` and `/git/commit-diff` responses, added loading states for both the file list and per-file diffs, switched diff state to `shallowRef`, and raised the diff request timeout to 60s.
- **Reliability & bug fixes**:
  - Locked `HostSettings` inputs and save/reload controls while a settings reload is in flight, and guarded provider refreshes against stale out-of-order responses.
  - Passed local daemon `serverId` into workspace fallback state derivation so cross-host delegated subagents whose parent ID collides with a local agent are not misclassified as local children.
  - Forwarded `LITEPASEO_COMPRESSION` in generated systemd and macOS LaunchAgent service definitions.
  - Prevented rejected/stale workspace remove updates from mutating empty-project listings, stopped caching failed root `fs/search` directory reads, guarded archived message search against multi-cursor cycles, and prevented in-flight usage responses from writing back after sign-out.
- **Engineering cleanup, tests & documentation**:
  - Modularized large views and server modules (`Settings.vue`, `ConversationView.vue`, `App.vue`, `NewSession.vue`, `HostSettings.vue`, `timeline-display.ts`, `workspace-routes.ts`, `host-directory.ts`), consolidated shared OpenAI endpoint and composer input helpers, and pruned dead exports and redundant comments.
  - Isolated all CLI/browser integration tests via `LITEPASEO_HOME`, consolidated historical milestone test suites by domain, replaced slow debounce sleeps with mock timers, removed obsolete research/validation docs, and updated the Guide, Provider Message Delivery, Troubleshooting, Cloudflare Access, and Performance docs.

## 0.20.0

- **Compact Turn Work Cards & timeline reading**:
  - Upgraded **Compact** chat density to summarize each turn's successful tool calls and reasoning into a **Turn Work Card** with hover category counts, an expandable edited-files list (`×N` call badge, cumulative `+A −D`, direct FileViewer and turn-diff navigation), and category filtering inside `BlockDetailsPanel` (including a multi-file diff switcher).
  - Auto-fold long user prompt bubbles (> 8 lines or > 600 characters) with persistent disclosure state, full-text Copy/Rewind/Outline preservation, and auto-expansion on conversation search jumps.
  - Added safe native Markdown `<details>` / `<summary>` collapsible blocks (preserving strict `html-policy="escape"`) and wide table horizontal scroll fade hints that keep sticky table actions unmasked and PNG exports unaffected.
  - Fixed horizontally scrolled long diff lines losing their red/green line backgrounds across timeline diffs, hover previews, and `ChangesPanel` (both working-tree and commit diffs, while keeping inline review forms within view and Wrap mode intact).
- **Sandboxed HTML/SVG & PDF previews + suffix file resolution**:
  - Reused the opaque-origin `/__genui-sandbox` iframe for lazy-loaded HTML/SVG preview in `FileViewer` (Preview/Source toggle, 50–200% zoom, line-jump to Source, up to 5 MB) and opt-in `Preview / Raw` toggles on closed ```` ```html ```` / ```` ```svg ```` code fences without exposing composer actions.
  - Added inline `.pdf` preview in `FileViewer` backed by a dedicated `/api/hosts/:host/fs/pdf` route enforcing `.pdf` extension, `%PDF-` magic-byte checks, 16 MB cap, and strict headers (while keeping `/fs/raw` strictly raster image-only), plus Open/Download fallbacks.
  - Added `/api/hosts/:host/fs/resolve` workspace suffix lookup so bare filenames and relative subpaths resolve automatically (preserving line jumps) or offer clickable disambiguation candidates on ambiguity.
- **AgentBoard Kanban upgrades**:
  - Added **Overview / Messages** tabs in `AgentBoardDetail` with Last sent message, exact timestamp tooltips, paginated **Load older messages**, attachment-safe Markdown previews, and clickable workspace file links.
  - Added right-click / `⋯` card menus, one-click model/branch/directory pill copying, board-level Rename, single-key shortcuts (`A`, `U`, `R`, `S`, `T`, `C`, `I`, `]`, `E`), collapsible desktop lanes, opt-in on-demand **Archived** lane with **Reopen**, mobile Prev/Next sheet navigation, live Sidebar status count badges, card density (`Compact` / `Standard` / `Full`) and lane width presets, safe `<mark>` search highlighting, CSS token breakdown bars, and per-subagent **Mark read**.
- **AI session titles, desktop hover previews & provider cards**:
  - Added one-click **Auto title** (with 7-second **Undo**) in Kanban and chat menus reusing the configured OpenAI-compatible server endpoint, plus non-zero tool exit codes (`exit N`) across collapsed rows, Turn Work steps, and `BlockDetailsPanel`.
  - Added lazy-loaded fine-pointer desktop hover previews for collapsed tool and reasoning rows (mutually exclusive with link hover previews, `Escape`/scroll/deactivation dismissal, and zero overhead on touch devices).
  - Added structured question history cards (`ask_question` / `request_user_input` / Codex async), Antigravity tool cards (`update_steps`, `call_mcp_tool`, `manage_task`), Codex email `mailto:` and file/visualization cards, tablet floating `BlockDetailsPanel` (`600–959px`), `ImagePreview` Copy/Quote path actions, touch long-press URL copy, and historical turn model/thinking preservation.

## 0.19.3

- Fix conversation timeline scrolling getting pulled back to the bottom on small upward mouse-wheel scrolls near the tail (for example while a next-message suggestion is loading or turn metrics settle); scrolling back down to the bottom edge re-attaches live tail following.

## 0.19.2

- Archived `Messages` search now paginates through all archived sessions on connected hosts (newest first, on demand) instead of stopping at the first 100 per host, while keeping Stop/Resume support.

## 0.19.1

- Command Center `Messages` search now scans all target sessions in one confirmed run (3 concurrent) with a **Stop** button to cancel midway and resume later, replacing manual 12-session batches.
- Added an **Active / Archived** scope toggle in `Messages` search so you can search archived sessions separately on hosts supporting `archivedAgentsFilter` (up to 100 per host), with one-click reopen or workspace restore on matching hits.

## 0.19.0

- Command Center gains nested model, thinking, profile, file, prompt, host filter and theme choices. Search live and archived sessions across hosts, or explicitly search message text in batches without a background index.
- Use Alt + backquote to cycle in visit order, or long-press the chat title on touch screens. The model picker remembers the last six choices per host.
- Group the virtualized sidebar by status, hide completed workspaces and preview a recent reply on hover or from the mobile workspace menu.
- Jump to prompts and move between conversation search matches. Cross-host message results open at the matching message.
- Combine shared subscription usage when the same named account reports slightly different reset timestamps. Show the freshest snapshot once and refresh all contributing hosts.

## 0.18.1

- Fix the native model dropdown flashing before the searchable dialog. Chats and new sessions now use one model button with provider filters, cross-provider search and a checkmark for the selected model.
- Reopen the picker on the staged provider and model, preserving compatible thinking and mode choices. Mid-chat harness switches still apply on the next message.

## 0.18.0

- Support Paseo 0.21.1. Waiting agents stay in the Running lane with a separate indicator; waiting on background work is not an active turn.
- Show delegated agents across connected hosts with workspace, branch, PR and CI context when available.
- Use the native archived workspace list on supported hosts, retaining history fallback for older daemons. Search and reopen archived agents from workspace actions or Command Center.
- Add opt-in MCP and native tool policies for new sessions on compatible hosts.
- Update saved host passwords without removing the host, or explicitly change the daemon password on supported hosts.
- Let native queue promotions wait for dispatch and refresh the queue even after an uncertain response.

## 0.17.2

- **Chat history dates & day dividers**:
  - Added calendar day dividers (`Today · …`, `Yesterday · …`, weekday + date, and year for prior years) in both main and subagent conversation timelines whenever the local calendar day starts or changes.
  - Updated `formatMessageTimestamp` so messages from earlier this week include the calendar date alongside the weekday and time (e.g. `Tue, 10 Nov, 23:23`) instead of weekday-only, and added full date-and-time hover tooltips on user message timestamps and turn footers.

## 0.17.1

- **Chat outline preview fix**: moved `-webkit-line-clamp: 2` onto an inner `.outline-preview-text` span inside `.outline-preview` so the 3rd line no longer bleeds into the tooltip's bottom padding.
- **Documentation**: streamlined `README.md` with Interactive UI dark/light screenshots and extracted the full setup & CLI reference into `docs/guide.md`.

## 0.17.0

- **Self-contained sandboxed interactive views (```` ```app ```` GenUI)**:
  - Added a zero-dependency, lazy-loaded `GenUiCard` (~3.6 kB gzip) that renders top-level ```` ```app title="..." ```` HTML/CSS/SVG/JS blocks inline in chat while keeping ordinary Markdown on the unsegmented fast path.
  - Served a dedicated opaque-origin sandbox route (`GET /__genui-sandbox`) with strict CSP (`sandbox allow-scripts; default-src 'none'; connect-src 'none'; frame-ancestors 'self'`), content-hashed `ETag` / `304` revalidation, and conditional `immutable` caching—leaving the main app's CSP untouched.
  - Bridged host light/dark palette variables, `ResizeObserver` auto-sizing (clamped with an Expand toggle), and `window.litepaseo.draft(text)` / `send(text)` over a private per-frame `MessageChannel` with bound native `UserActivation` gating, host-side rate limiting, single-flight confirmation dialogs (defaulting focus to **Cancel** with full WYSIWYS text preview), and a `Confirm` / `Draft only` preference.
  - Added streaming skeleton states (never mounting incomplete frames), offscreen state preservation with a bounded LRU budget (`MAX_LIVE_FRAMES = 4`), `KeepAlive` scroll-anchor protection, Code/Preview/Copy/Reset/Collapse controls, and CSP/script diagnostic banners.
  - Added opt-in **Interactive UI in new sessions** (`systemPrompt` injection with idempotency marker, ~170 tokens), a per-session **Interactive UI** toggle chip in `NewSession`, and a built-in `/ui <request>` composer slash command (folded via `<system-notice>` and stripped cleanly on copy, optimistic display, and rewind).

## 0.16.0

- **Paseo 0.19.0 SDK & lean client architecture**:
  - Upgraded `@getpaseo/client` and `@getpaseo/protocol` to `0.19.0` and switched live host connections to `createLeanHostClient` (envelope-level protocol parsing with forward compatibility and zero per-message AOT/Zod overhead), reporting `appVersion` and `clientInfo` (`LitePaseo` / `web`) to connected daemons.
  - Added safe relay E2EE and changed daemon-key diagnostics, rendered `provider_switch` timeline cards, served signed host/agent-scoped URLs for daemon-uploaded `user_message.images` (while keeping local message images prioritized), added proportional client-side 2000 px image resizing (skipping animated GIFs and guarding against size growth/upload limits), and added safe worktree archive handling (`force` retry confirmation, structured `canceled` handling, `directoryLeftBehind` notices, and automatic notice cleanup on Undo).
- **Mid-chat provider switching & searchable Model Picker**:
  - Added `POST /api/hosts/:host/agents/:agent/switch-provider` (gated on `providerSwitching` and `agentMessageQueue`, with destination-provider attachment capability checks and sanitized errors) and forwarded `expectedProvider` on `/config` updates.
  - Added a lazy-mounted, zero-dependency searchable `ModelPicker` supporting cross-provider search, `shownModels` ordering, collapsible `More models` / `Legacy models` (revealed during search), keyboard navigation, one-tap **Save as profile…**, and running-agent control snap-back protection.
  - Added per-agent provider-switch draft banners in the composer with idle/queued switching, separate target-provider image incompatibility warnings, and optimistic bubble suppression for queued switches.
- **Host-native persistent message queues**:
  - Integrated Paseo 0.19 host-native queues (`features.agentMessageQueue` + `nonAgentMessageQueue`) via an on-demand, ref-counted `HostQueueWatcher` (zero idle polling, `state: "dispatching"` mapping, and authoritative `data: null` clearing), merging seamlessly with legacy `ServerSendQueue` fallback on older hosts.
  - Host-queued messages support idempotent attachment-bearing enqueue, steer-first **Steer now / Send now** promotion, and withdraw-to-composer **Edit** with draft protection and pre-withdrawal confirmation for attachments or provider switches.
- **Host Settings & Device Settings 0.19 parity**:
  - Updated Host Settings with unified **Agent tools** master and group switches (`orchestration`, `schedules`, `changeRequests`, `browser`) with legacy fallback, creation-only Agent Profile `systemPrompt`, host-wide Metadata Generation `instructions`, per-provider `shownModels` selection, always-visible `relay.requireProtectedSecurity` defaults on 0.19 hosts, first-class **Tailscale** controls (fast status, refresh, toggle, and disconnect confirmation), and on-demand **Connected devices** inspection with top-bar jump navigation.
  - Added a **Host settings** shortcut card (with daemon version and live status) directly inside LitePaseo Settings, and split Web Push preferences into three per-device toggles: **When an agent needs your input**, **When a turn fails**, and **When a turn finishes** (with backwards-compatible fallback for existing subscriptions).
- **Usage reports upgrade (`listUsageReports`)**:
  - Upgraded `UsageService` to `listUsageReports` (with legacy `listProviderUsage` fallback), surfacing enterprise spending `details`, `balances`, actionable `unavailable.problem` explanations, manual-refresh `not_fetched` quotas (such as Antigravity) with independent per-report cooldowns and concurrent coalescing, per-report recency cross-host deduplication, and zero-polling turn-end cache invalidation.
- **Workspace Script tunnels, Plugin Scorecards, Files filter & session import**:
  - Added on-demand public tunnel sharing to `ScriptsMenu` (`/tunnel-providers`, `/tunnel/open` with 45 s timeout and failure reconciliation, `/tunnel/close`, strict HTTP(S) URL validation, and BFF tunnel-diagnostic sanitization).
  - Surfaced Plugin Gallery **Scorecards** (health grade, review score/notes/capabilities, revision history, and safe HTTPS links/funding via `@getpaseo/protocol/plugin-registry` helpers), added debounced file search plus **Copy path** and **Download** quick actions to `FilesPanel`, and added **Open in a new workspace** (`newWorkspace`) to CLI Session Import.

## 0.15.0

- **Selection floating bar (`Copy` & `Add to chat`)**: selecting text in replies, reasoning, tool output, or prompts opens a floating bar to copy or quote straight into the composer (automatically formatting code surfaces as fenced blocks with language tags and prose as blockquotes).
- **Markdown table tools & native PNG export**: tables gain a corner menu for **Copy Markdown**, **Copy PNG** (zero-dependency `SVG foreignObject` + 2D Canvas export with padding, shadow, and total-pixel memory budget), and **Add to chat**, plus drag/multi-cell selection that copies or exports selected rows with headers.
- **Zoomable multi-image gallery viewer**: upgraded `ImagePreview` with cursor-centered wheel/pinch zoom (0.25×–8×), drag panning, double-click/double-tap reset, drag-to-dismiss, natural pixel dimensions, and `←`/`→` navigation across images in the conversation.
- **Upgraded live Agents Kanban (`AgentBoard`)**:
  - Added search, Host/Project/Label/Provider filters, `Done` time windows (`24h` / `7d` / `All`), sorting (Recent / Oldest / Project / Title / Context), hidden-card counts with one-click reset, and collapsible nested subagents.
  - Added richer cards with project icons, git branch & diff badges, provider/model/thinking pills, inline SVG context-usage rings, visibility-gated elapsed timers, and direct **Allow / Deny** permission approval without leaving the board.
  - Added an on-demand card detail side panel / mobile bottom sheet (previewing first prompt, latest reply, structured `PermissionForm`, usage, and subagents), `J/K/H/L/Enter///Esc` keyboard navigation, and single-column tabbed lanes on mobile.
- **Tool call row enhancements**:
  - Grouped consecutive same-file `read` / `write` / `edit` calls in the same turn into one compact row with count badges, cumulative `+add −del` stats, and an inline step pager.
  - Persisted row disclosure states in a bounded LRU store across windowing and `KeepAlive` switches, added an **Auto-expand failed tools** preference, improved Shell/MCP command parsing and icons, and added lazy inline thumbnails (with sandboxed SVG preview) for image `read` calls.
- **Lazy-loaded Block Details panel / bottom drawer**: inspect tool calls, reasoning, and todos in a resizable desktop side panel or mobile bottom sheet with turn-wide `‹ ›` navigation, streaming tail-follow + **Back to latest**, line-wrap toggle, copy, and persistent font-size / pinch zoom (with an optional touch-drawer preference in Settings).
- **Structured reasoning & pinned live Todo checklist**: reasoning blocks parse standalone bold/heading sections with live latest-section headlines while streaming and long-paragraph folding; Todo cards show a progress ring and a **Pin** control that keeps a floating live checklist synced to the latest plan.
- **Desktop link hover preview cards**: hovering local file links or external web links on fine-pointer desktop devices shows an actionable preview card (file size via metadata-only `/fs/stat`, or SSRF-safe DNS-pinned `/api/link-preview` page title with 64 KiB cap, 4s timeout, and LRU cache), controllable via **Settings → Link hover previews**.
- **Structured extension cards & enhanced code blocks**: collapsible cards for `<system-notice>`, `<task-notification>`, `<irc>`, and `<paseo-system>` envelopes (in both assistant and incoming user rows); Codex `::code-comment`, `:codex-file-citation`, `:::writing` (tone tabs, word/CJK count, folding), and follow-up chips; and `CodeBlock` headers with language label, **Wrap**, **Copy**, and **Preview / Raw** toggle for Markdown/plain-text fences.

## 0.14.5

- **Fix mobile (iPhone PWA) horizontal viewport shift and chat header overflow**:
  - Switched `.shell` (compact layout), `.main`, and `html`/`body` (`overflow-x`) to `overflow: clip` so `.shell` is no longer a programmatic scroll container that can get stuck with a non-zero `scrollLeft` across thread switches.
  - Replaced `scrollIntoView()` in `ChatHeader.vue` with direct `tabsEl.scrollLeft` adjustment so switching sessions while the detail pane slides in never scrolls ancestor containers.
  - Allowed `.session-stats-wrap`, `.session-stats-chip`, and `.chat-subagents` to shrink cleanly and tightened `.chat-head` spacing on narrow touch screens so the header never overflows the viewport.

## 0.14.4

- **Accessible session switching when a workspace has many sessions**:
  - Added a pinned right-side **All sessions** picker (`AgentTabsPicker.vue`) to the tab bar showing the full scrollable list of sessions in the workspace (with search filtering when there are 8+ sessions, plus quick rename and close actions).
  - Enabled vertical mouse-wheel horizontal scrolling on `.agent-tabs` and auto-scrolling the active tab into view when switching sessions.
  - Removed the 50-session cap on `threadAgents` so all sessions in a workspace remain reachable.

## 0.14.3

- **Rename individual agent sessions**:
  - Added `POST /api/hosts/:host/agents/:agent/title` backed by `driver.updateAgent(agentId, { name })`.
  - Added `RenameAgent.vue` dialog and `AgentTabMenu.vue` context menu for agent tabs, with multi-device entry points: a quick edit button on the active session tab (touch-friendly on mobile), right-click menu and double-click on any session tab, **Rename session…** in the chat header `⋯` menu, and **Rename current agent session** in the Command Center.

## 0.14.2

- **Paste, drag-and-drop, and attach images/files on the first message of a new session**:
  - `NewSession.vue` now mounts `AttachmentPanel`, adds the `+` attach button, supports pasting screenshots/files (`@paste`), drag-and-drop uploads, and rich-text hyperlink paste, and renders image previews in the optimistic first-message bubble while the session starts.
  - Added draft attachment staging endpoints (`/api/hosts/:host/draft/:provider/attachments`) and forwarded `images`, file `attachments`, and `clientMessageId` through `POST /api/hosts/:host/agents`, persisting first-message images via `saveMessageImages` so they display and survive reloads.

## 0.14.1

- **Efficiency & battery-saving fixes**:
  - Make `TimelineView.setActive(true)` idempotent so running-agent metadata ticks never bypass the 1.5 s pull cadence or pull unwatched views; stop initial-load failure retries when the last viewer leaves, and propagate `/timeline/latest` request aborts.
  - Eliminate permanent SSE connection leaks when closing `TerminalPanel` during creation; pause terminal and hidden chat streams (and elapsed timers) while hidden behind another workspace pane (keeping the Subagents panel live when open), and align terminal replay scrollback to 5,000 lines.
  - Consolidate sidebar queue summaries onto the shared `/api/stream` connection (per-stream deduplication, eliminating two permanent SSE streams per tab and empty-queue broadcasts) and guard send-queue synchronization before bypassing a paused queue.
  - Skip synchronous `highlight.js` tokenization while fenced code blocks are still streaming, highlighting once when closed or settled.
  - Move `availableLabels` computation on-demand into the open sidebar view menu, gate prompt-outline fetches/scroll measurements on whether the rail is enabled, cap `SubagentConversation` to the 150-row display window, prune collapsed `ChangesPanel` commit-diff DOM/cache, defer Markstream loading until a conversation opens, and pause idle/background timers (`use-composer`, `SessionList`, `App` usage, `HostSettings`, `viewing-presence`, `motion-clock`).
- **Correctness fixes**:
  - Fix conversation fork attachment schema to match `@getpaseo/protocol` (`type: "text"`, preserving `contextKind`) so forked sessions round-trip cleanly.
  - Fix `NewSession` `cwd` TDZ watcher ordering, retry idempotency-key preservation on failed submits, and existing-workspace worktree `cwd` preservation (`App.vue` + `NewSession.vue`).
  - Fix Command Center workspace selection routing (`selectThread`), cross-workspace isolation in `ChangesPanel` and `ScriptsMenu`, per-agent persistence of collapsed long pastes, cross-reconciliation deduplication of ID-less optimistic messages, cross-view `TimelineView` resume token collisions, compact-mode turn footers, native suggestion initial-load reactivity, `/board` startup isolation, pending notification taps before auth, and `FilesPanel` `finally` cleanup.
  - Fix `/fs/read` and `/fs/download` `413` size-limit handling, UTF-8 download `Content-Disposition` headers, Hono `bodyLimit` `413` JSON responses, archived-workspace pagination, host-reconnect send-queue sync, `HostBackgroundWork` live-update race, `NextSuggestionCache` in-flight invalidation, `Notifier.test()` delivery counting, terminal exit output flush, and `litepaseo start` readiness waiting.
- **Cleanup & toolchain**:
  - Remove dead push-timeline subagent adapters and obsolete attachment-store methods, deduplicate shared wire types and composer input helpers, and add 8 regression tests.
  - Upgrade `vite-plus` to `1.8.0` (with `tsrs` and `oxlint` 1.94), `vue-tsc` to `3.3.14`, and minor dependencies; add `npm run lint` (wired into `check` and CI), `npm run typecheck:ts` (`tsrs --fast`), and parallelize `scripts/compress-web.mjs`.

## 0.14.0

- Upgrade `@getpaseo/client` and `@getpaseo/protocol` to `0.17.4`.
- **Sidebar multi-select batch archive & hover quick-archive**:
  - `Shift+Click` any workspace row (or choose **Select…** from the thread menu) to enter multi-select mode with range selection, a sticky batch action bar, a single confirmation prompt, and a unified 6-second Undo toast (`Cmd/Ctrl+Z`).
  - Added a hover quick-archive icon button on desktop workspace rows.
- **One-tap blockquote copy**:
  - Top-level Markdown blockquotes in assistant replies now show a **Copy** control in the top-right corner that copies the quote body cleanly without `> ` markers.
- **Import CLI sessions**:
  - Browse, search, and filter recent local CLI sessions (Claude Code, Codex, Pi, Antigravity, etc.) from the sidebar footer or Command Center and import them directly into LitePaseo, preserving partial results and provider warnings.
- **Command Center enhancements**:
  - Added **Rewind latest turn** for active conversations whose provider supports rewind.
  - Added host **Agent Profiles** (`Profile › <name>`) searchable by name, provider, model, or mode—applying directly to matching active agents or opening a pre-configured draft session for other providers—plus draft model/thinking shortcuts before the first message.
- **Worktrees from existing branches or GitHub PRs**:
  - `NewSession` now supports creating worktrees from a **New branch**, **From branch** (with live host branch suggestions), **From PR** (`#123`), or an **Existing** worktree.
- **Built-in Plugin Gallery**:
  - Browse, search, filter by category, inspect README details, and install plugins from the host's Paseo plugin registry directly inside Host Settings → Plugins.
- **Add Project dialog overhaul**:
  - Unified into three tabs (**Existing**, **Clone**, **New folder**) with `Cmd/Ctrl+1/2/3` shortcuts, select-then-confirm rows, preserved tab drafts, and host-side folder creation.
- **Rich-text hyperlink paste & Issue/PR autolinking**:
  - Pasting rich text containing hyperlinks into the composer preserves `[label](url)` Markdown links; `owner/repo#123` (and repo-scoped `#123`) references in replies and file previews link directly to their forge issues.

## 0.13.5

- **Fix missing workspace unread indicator (green dot) & tighten auto-read**:
  - Reconcile workspace effective state from active root agents in `Hosts` / `HostWorkspaces` (matching Paseo's `deriveEffectiveWorkspaceStatus` fallback) so a lagging or `"done"` `workspace_update` never hides an unread/running/failed/needs-input root agent, while same-workspace subagents only contribute while running.
  - Gate automatic `/read` marking on actual foreground conversation viewing (`!document.hidden && document.hasFocus()`, `tab === "chat"`, detail open on compact layouts, and not viewing a file or terminal), trigger it when returning to the foreground, and reset the dedupe marker after unread clears or manual "Mark as unread".
- **Instant optimistic first prompt when starting a new session**:
  - `NewSession.vue` now displays the submitted first prompt immediately at 0 ms as an optimistic user bubble with a `Starting session…` indicator while `POST /api/hosts/:host/agents` is in flight (restoring the draft and idempotency key cleanly on error).
  - Hand off the submitted prompt to `OptimisticStore` on creation and render it through the `pendingSelection` gap until the live `ConversationView` mounts and reconciles with the daemon row.

## 0.13.4

- **Close individual agent session tabs in a workspace**:
  - When a workspace has multiple active agent sessions, each agent tab now shows a close (`×`) button and supports middle-click to close (archive) that session without archiving the entire workspace.
  - Always prompts for confirmation before closing (with an active-session warning when running or waiting for input); host history is preserved, and closing the active tab immediately switches to another session in the workspace.
  - Add **Close current agent session** to the Command Center when multiple sessions are open in the workspace, and raise the per-workspace displayed agent tab cap from 12 to 50.

## 0.13.3

- **Instant 0 ms send feedback (optimistic user messages)**:
  - Submitted messages (`send`, `steer`, `interrupt`) now appear in the conversation immediately at 0 ms with their text, image previews (using owned object URLs), and attachment names, scroll straight to the bottom, and transition seamlessly into the `Working…` indicator once acknowledged.
  - Deduplication matches daemon `user_message` rows strictly by `clientMessageId`/`messageId` first and falls back to 1-to-1 FIFO content matching guarded by `baselineSeqEnd` (so repeating prompts like `"continue"` never dismiss new bubbles prematurely), with zero duplicate frames.
  - Mobile flaky-network safety: if the real SSE row arrives before the HTTP response completes or drops, the send is confirmed positively instead of triggering a false `uncertain` warning; failed or unconfirmed sends roll back the optimistic bubble cleanly and revoke owned blob URLs.
- **Post-send fast burst in `TimelineView`**:
  - Replace the idle-only 500 ms follow-up with a bounded fast-burst window (up to 6 checks at 300 ms, also active while running or on newly created empty conversations) that exits immediately as soon as the new row lands and returns to the 1.5 s steady-state cadence (0 polling when idle).
- **Cleanup**:
  - Remove duplicate `turnMetrics` fallback template branches in `ConversationView.vue`.

## 0.13.2

- **Wake + Pull single-source-of-truth timeline (`TimelineView`)**:
  - Replace the dual push+pull local projection state machine with a single authoritative source (`fetchAgentTimeline(..., projection: "projected")`), cutting complexity in half and eliminating push/pull drift.
  - Zero polling and zero timers while a conversation is idle; running conversations pull at a low 1.5 s cadence while watched and push only changed rows using a monotonic view `revision` so returning tabs always receive late `turnMetrics` and updates cleanly.
  - Detect rewind/truncation without epoch changes and >60-row gaps, resetting cleanly instead of leaving stale rows or holes; preserve turn-end settle checks across in-flight pulls; stop polling completed subagents automatically; wake watched views on host reconnect and message send/rewind.
- **Mobile & flaky-network resilience**:
  - Add a 45 s stall watchdog (paired with the 20 s server heartbeat) plus `online` and `pageshow` (bfcache) reconnect triggers to `event-stream.ts` so half-open mobile sockets recover automatically.
  - Trigger a background verification pull when a returning client resumes a cached view older than 5 s.
  - Tighten `/timeline/latest` timeout from 60 s to 15 s, abort wedged initial loads on mobile resume, and bound daemon timeline pulls with a 20 s safety timeout so a slow remote host never locks `inFlight`.

## 0.13.1

- **Fix intermittent missing turn stats (`turnMetrics`)**:
  - Refresh tail `turnMetrics` even while a kept-alive conversation is backgrounded, retry (`600ms` / `1500ms`) if the latest turn's metrics haven't landed yet, and match overlapping `seqStart`–`seqEnd` ranges.
  - Track `metricsTouched` rows in `TimelineView.resumeOps` so returning to a cached tab always receives newly attached `turnMetrics` even though `seqEnd` did not advance.
  - Render `turnMetrics` on standalone rows without a `turnId` as well.

## 0.13.0

- **Workspace scripts & services runner**: run, stop, and inspect `paseo.json` scripts and services directly from the chat header, including live status, port badges, and service URL links.
- **Changes panel Git workflow**: compare uncommitted changes or diff against a configurable base branch, browse commit history with per-file commit diffs, commit (with optional auto-generated messages), push, create pull requests, and view PR status & CI checks.
- **Inline diff review comments**: click `+` on any diff line (or file) to add review comments and send them all as a structured prompt to the active agent.
- **Fork conversation**: fork any workspace conversation from the thread menu or Command Center into a new draft session carrying its context attachment so you can switch provider, model, or worktree.
- **Workspace labels**: assign, create, and delete 10-color workspace labels, display label chips in the sidebar, and filter workspaces by label in the sidebar and Command Center.
- **Composer history recall & long-paste collapse**: press `↑`/`↓` in an empty composer to recall previous prompts; long text pastes (> 1,500 chars or > 30 lines) collapse into expandable chips and recombine on send.
- **File downloads**: download any workspace file (including binary/non-text files) from `FileViewer` via a bounded, safe attachment endpoint.
- **Fix live turn stats reliability**: preserve `turnMetrics` across `TimelineStore` resets, propagate turn metrics from any row in the turn into the turn footer, and retry tail metrics refresh once after turn completion.

## 0.12.2

- **Next message suggestions compatibility & testing**: switch default token limit to `max_completion_tokens` (512) with automatic fallback to `max_tokens` for older gateways, fixing 400 errors on newer OpenAI/reasoning models; add a **Test** button in Settings to verify the configured endpoint directly.
- **Live turn stats refresh & summary**: automatically refresh the tail's projected `turnMetrics` when a turn finishes so Speed, Tokens, Cache, and Cost appear right away without reloading; show Speed, Tokens, and Cost directly in the turn footer button (skipping Model/Elapsed already shown beside it).

## 0.12.1

- Fix checkbox layout for **Auto-expand thinking** and **Chat outline rail** in Settings (use `switch-row` and `switch` styling so labels no longer collapse vertically).

## 0.12.0

- Upgrade `@getpaseo/client` and `@getpaseo/protocol` to `0.17.3`.
- **Composer `/` & `@` autocomplete**: type `/` for provider slash commands and skills, or `@` to fuzzy-search and insert workspace file paths.
- **Command Center (`Cmd/Ctrl+K`)**: lazy-loaded global palette with Workspaces (including archived search and restore), Files, and Actions tabs.
- **Archive Undo & Archived Workspaces**: 6-second Undo toast (`Cmd/Ctrl+Z`) after archiving, plus an Archived Workspaces browser in the sidebar footer to search and restore past sessions.
- **Background work & heartbeats**: live collapsible bar above the composer showing running background tasks and heartbeats with one-click stop, multiplexed over the existing timeline stream.
- **Native turn & session stats**: expandable per-turn metrics in the turn footer and session metrics in the chat header (timing, tokens, cache, cost); automatically deduplicates legacy `turn-speed` plugin rows.
- **Reading & Chat preferences**: configure content width (Default / Wide / Full), text size, send shortcut (`Enter` vs `Cmd/Ctrl+Enter`), default running delivery mode, chat detail density (Full / Compact / Replies), auto-expand thinking, and chat outline toggle. Added `Cmd/Ctrl+/` (model picker) and `Cmd/Ctrl+Shift+/` (cycle thinking) shortcuts.
- **Workspace multi-agent, existing worktrees & Add Project**: start a new agent directly inside an existing workspace (`+`), pick an existing git worktree in New Session, and add projects from host directories, recent suggestions, or GitHub clone.
- **Provider online updates**: show installed CLI versions, provider docs links, update checks, and inline CLI updates in Host Settings.
- **Usage enhancements**: display native quota exhaustion forecasts (`runsOutAt`), balance-based accounts (OpenRouter, Copilot, etc.), and per-browser source reordering and visibility toggles.
- **Built-in Next message suggestions**: configure one OpenAI-compatible chat endpoint in LitePaseo Settings to predict an editable next message (with Tab completion and risky-action send protection) across all hosts without any daemon plugin.

## 0.11.0

- Show projects with zero active workspaces in the sidebar, matching Paseo: daemon `emptyProjects` snapshots, archive transitions, and `project.update` events stream live to the browser, with full support for pinning, host/search filtering, project menus/settings, and starting a new session.
- Replace the New Session modal with an inline draft conversation view that uses the standard chat composer: pick the agent (harness), model, thinking level, mode, agent profile, worktree, and use voice dictation directly. Leaving or closing without sending creates nothing on the host.

## 0.10.0

- Security hardening:
  - Tie stored voice-input API keys to their transcription service's origin so changing the base URL requires entering a key again, and reject credentials, query strings, or fragments in the base URL.
  - Block local, private, and link-local addresses (including across DNS lookups, redirects, and page `<link>` tags) when importing project icons by URL.
  - Prune expired sign-in rate-limit entries so a flood of clients cannot permanently lock new logins into the shared overflow bucket, and trust forwarding headers only from loopback proxies.
  - Guard WebSocket upgrade URL parsing against malformed targets, restrict service-worker notification clicks to same-origin URLs, and protect emitted links/images in the fallback Markdown renderer from formatting corruption.
- Stability, concurrency & resource cleanup:
  - Fix materialized message images on macOS (where `/tmp` and `tmpdir()` resolve through `/private`), and add a UUIDv4 fallback so plain-HTTP LAN connections work without `crypto.randomUUID`.
  - Fix KeepAlive conversation switching so a late load from a backgrounded conversation never marks the newly opened conversation as read, and fix the tab/app waiting badge tracking the wrong store.
  - Fix race conditions across the terminal (input batches stay with the terminal they were typed into), file browser, file viewer, agent controls, attachment retries, and schedule editor (editing a schedule no longer resets a non-default model).
  - Add byte-based backpressure and cleanup to SSE streams, graceful shutdown and preview-window cancellation to push notifications, a timeout and lower memory footprint to the server send queue, and full cleanup of message images, pins, and queued messages when removing a host.
  - Fix subagent event retry loops, HostMirror paged-snapshot overwrites, TimelineView catch-up edge cases, and frontend menu/KeepAlive listener leaks.
- UI, accessibility & mobile polish:
  - Replace native browser `confirm()` prompts with a theme-aware confirmation dialog and shared keyboard/focus-trap handling across dialogs and menus.
  - Eliminate theme flash on load with a CSP-hashed inline script, sync the PWA `theme-color` with the active sidebar color, and raise faint/warning text contrast to meet WCAG AA.
  - Fix styling in conversation search, composer notices, and header panel active states; improve mobile touch targets, landscape safe areas, and narrow header layout.
- Codebase modularization:
  - Split the server (`app.ts`), web shell (`App.vue`, `HostSettings.vue`), and stylesheet (`style.css`) into focused modules, lazy-loading the Kanban board and shrinking both the main JS and CSS bundles.

## 0.9.2

- Open conversations with a plain request instead of the live stream. On an iPhone web app behind a Cloudflare Tunnel, the stream's first 16 KB arrived at once but the rest of a conversation was held back until the stream's next heartbeat, about 20 seconds later. A plain response has an end, so nothing waits for more data. The live stream then resumes from those rows and carries only what changes. Servers or proxies that do not offer the new request (`GET …/timeline/latest`) still get the rows from the stream, as before.
- While a conversation opened this way is still loading after 3 seconds, the page says "Still loading this conversation": the request answers only with the whole conversation, so it cannot tell which layer is waiting. Slow-open reports say which way the rows came (`via`).

## 0.9.1

- Compress live streams and larger API responses (1 KB and up) with brotli or gzip, as the browser accepts. A conversation's first rows usually shrink 3-6 times, for example 157 KB to 27 KB, which saves mobile data. Every stream event is flushed as it is written, so compression never holds one back. Turn it off with `litepaseo config set compression off` if a proxy in between mishandles compressed streams.
- Diagnose slow conversation opens on phones: browser reports now say which kind of browser it was (engine, system, installed web app; never the user agent string), the connection protocol and compression, and how the stream's body arrived (pieces, sizes, arrival times, the longest silence). The 20-second waits still seen on an iPhone web app behind a Cloudflare Tunnel delivered first bytes within about 200 ms but the rows only with the next heartbeat; these reports should show where they were held.

## 0.9.0

- Switch back to a conversation you opened recently and it shows at once, where you left it: the last 5 conversations (3 on phones) stay rendered. Out of view they do nothing: no connection, no timers, no rendering. Coming back, only messages that changed meanwhile render again. In a test switching between real conversations at 4x CPU slowdown (an approximation of a phone), rows were on screen in 162-196 ms instead of 340-384 ms, using less than half the CPU.
- Coming back to a conversation, or to the tab after it was in the background, downloads only what changed instead of the latest 200 rows again: in the same test, 0.1-0.4 KB instead of 175 KB. The server keeps a conversation ready for 5 minutes after the last viewer leaves (was 30 seconds), so coming back within that time does not reload it from the host.
- Next-input suggestions stay with their conversation: switching away and back keeps the Tab completion, and a suggestion that arrives after you switched no longer lands in another conversation's composer.

## 0.8.1

- Fix conversations that sometimes took about 20 seconds to load behind a Cloudflare Tunnel, showing "Waiting for the host to load this conversation". The host had answered at once; the tunnel held the stream's latest bytes until more arrived, which for an idle conversation was the next 20-second heartbeat. Each burst of live updates is now followed by a few bytes of padding, which pushes it through. This applies to every live stream, including the sidebar and queues.
- A conversation that waits for data the network has not delivered now says so ("Connected, waiting for the network to deliver data") instead of blaming the host: the page counts the stream as connected only once its first bytes arrive, not when the response headers do. Slow-open reports add `firstByteMs`.

## 0.8.0

- Refresh a host's model lists from its settings: the Paseo daemon caches each provider's models until asked, so a newly released model (such as a new Codex model) stayed hidden in new sessions and profiles. Providers now show how many models they report and when the list was fetched, with "Refresh models" for every provider or one at a time; the result names any new models found.
- Rework host settings. Every provider is listed, including disabled and uninstalled ones, with its status and models; its options, diagnostic and refresh open in place. Custom providers can be removed on hosts that support it.
- Agent profiles and metadata generation pick provider, model, thinking level and mode from what the host reports instead of free-text IDs. Profiles and terminal profiles collapse to one-line summaries.
- Save changes from a bar that stays in view, with Discard and Ctrl/Cmd+S. Saving is blocked, with the reason shown, while a profile lacks a name or provider or an additional model lacks an ID. Leaving the page with unsaved changes asks first.
- Fix: opening a provider's options marked the page as changed; terminal profile arguments dropped newlines while typing; diagnostics showed as escaped JSON; plain checkboxes stretched across the row; changing one relay option resent the other; "Host plugins" showed on hosts without plugin support, where saving it failed; the plugin list did not load on hosts that report plugin management but not plugins; IDs for new profiles failed on plain-http addresses.
- After a daemon restart or update completes, the page reloads what the host now reports.

## 0.7.2

- Show images agents send from anywhere on their host, not only from their working directory: a screenshot in another repository or a temp folder used to appear as a link that copied its path. LitePaseo now reads it through the host's daemon, from the image's own folder. Images Paseo saved on a remote host's machine now show too. Only raster images (PNG, JPEG, WebP, GIF, BMP, AVIF) up to 16 MB are served this way; an image that no longer exists shows "Image failed to load".

## 0.7.1

- Recover in seconds when a host's connection goes silent: after a laptop sleeps, Wi-Fi changes or a network drops the connection without closing it, a conversation could load for up to about 50 seconds with no error until the Paseo SDK noticed. When a conversation is still loading after 2 seconds, LitePaseo now pings the host and reopens the connection if it does not answer within 3 seconds. In a test with a deliberately silenced connection, opening took 8 seconds instead of 49.
- Log every slow conversation open, including a browser joining a conversation that was already loading and one that gives up waiting (for example by reloading the page), as `timeline_wait`. Hosts that stop answering are logged as `host_unresponsive`, recoveries as `host_reconnected`. Diagnostic log lines now carry the time.
- Start each live stream response at once, so a slow open shows whether the wait was in LitePaseo, the network in between, or the host.

## 0.7.0

- Show an agent's subagents in its conversation, as the official Paseo app does. A header button sums them up (for example "3 subagents", "1 working", "1 needs input") and opens a Subagents panel that lists agents it delegated through Paseo and subagents its provider runs (Claude Task, Codex, pi-subagents and others), with live status.
- Open a provider subagent's conversation in the panel, read-only and live, with earlier messages on request. A subagent tool call in the conversation also gets an Open button.
- Open a delegated agent from the panel; its header links back to the parent agent. The sidebar is unchanged.
- The subagent list travels on the conversation's existing stream, so opening a chat needs no extra connection. LitePaseo follows the daemon's subagent events only while a conversation is open, plus 30 seconds.

## 0.6.11

- Hold pushes briefly while you are using LitePaseo on another device: a finished turn waits 45 seconds, an input request or failure 20 seconds, and a conversation you open in that time is not pushed to your other devices. A browser counts as in use while it is in the foreground with keyboard, pointer or touch input in the last 2 minutes; with nobody at a device, pushes go out at once as before.
- A conversation opened only briefly, then left, also counts as seen for later pushes.

## 0.6.10

- Merge push notifications per project on the server, so iPhones benefit too: 0.6.9 merged them in the service worker, which iOS does not support. Finished turns send at most one push per project every 2 minutes; turns finishing during that time go out together when it ends (for example "repo · 3 finished", newest first). Input requests and failed turns still notify immediately, listing the project's other unseen updates too.
- Leave conversations out of later pushes once you have opened them, replied, or answered their question.

## 0.6.9

- Merge push notifications per project: one notification per project lists the latest event of each conversation (for example "repo · 3 conversations, 1 needs input"), instead of one notification per conversation.
- Alert only for a project's first event or a conversation that needs your input; later finished turns in the same project update the notification silently. Tapping it opens the conversation waiting for you, else the newest one.

## 0.6.8

- Offer a reload when the server runs a different LitePaseo version than the open page, so long-lived tabs and installed apps pick up upgrades.
- Say what a conversation still loading after 3 seconds is waiting for: the connection to LitePaseo, or the host loading it.
- Add page age and recent background time to slow-open reports, to identify stale connections after sleep or network changes.

## 0.6.7

- Send a conversation's first rows as soon as the daemon returns them, instead of after the 500 ms live-update batch.
- Log slow conversation opens (over 3 seconds) with a per-layer breakdown and no conversation content: `timeline_slow` from the server (daemon subscription, history read, retries) and `timeline_slow_client` from the browser (stream connected, rows arrived, rendering, or left before rows arrived).

## 0.6.6

- Make the sidebar count under Workspaces/Recent always the number of workspaces listed, matching the host filter chips; it previously showed the number of projects under a Workspaces label. Hovering the count shows both, e.g. "45 workspaces in 23 projects".

## 0.6.5

- Publish releases to npm automatically from GitHub Releases through npm Trusted Publishing, with provenance. No application changes.

## 0.6.4

- Open local file links in agent messages in a workspace file tab instead of a page that does not exist. Absolute, relative, `file://`, `~/` and Windows drive paths are recognized, including link text with brackets or an image; the link also works in a new tab.
- Scroll to and mark the lines a link names (`:12`, `:12:3`, `:12-20`, `#L12`, `#L12-L20`) once; returning to a file tab keeps its scroll position, rendered or source view and marked lines. Markdown files opened at a line show their numbered source.
- Show directory links in the Files panel, expanded and selected.
- Resolve relative links and images in Markdown files opened in a tab against that file. Images in messages and files load when the host can serve them; SVG and other non-raster files become links that open them, and anything else (paths outside the workspace, images Paseo saved on a remote daemon's machine) becomes a click-to-copy path instead of a broken image or link.
- Fix Copy path in file tabs for absolute paths.

## 0.6.3

- Suppress conversation push notifications across devices while a foreground browser is viewing that conversation; expire disconnected viewers automatically.

## 0.6.2

- Trigger automatic history paging from touch gestures at scroll boundaries, including short windows; reset paging intent when switching conversations.
- Bound the initial timeline fetch instead of expanding entire turns, avoiding oversized initial loads for tool-heavy conversations.

## 0.6.1

- Make message image previews scrollable so square and tall images remain fully accessible on desktop and mobile; keep a visible close button and support keyboard scrolling.

## 0.6.0

- Set an instance name in Web Settings; show it in browser tabs, the sidebar and sign-in, and synchronize it across connected clients.
- Add per-host settings for agent instructions, orchestration/browser tools, idle cleanup, restart recovery, workspaces, usage and relay, with capability checks, conflict detection and save verification.
- Manage agent and terminal profiles, and select them when creating sessions and terminals. Configure providers, additional models and metadata generation priorities.
- Manage Paseo skill selection and installed host plugins, including trusted source installation. Keep LitePaseo voice input and notifications independent.
- Show remote daemon versions and status; request remote updates and restarts, track progress across navigation, and verify the replacement worker and installed version before reporting success. Respect Desktop-managed and unsupported installations.
- Increase phone conversation text to 16px and improve form and supporting-text sizes without changing desktop typography.

## 0.5.7

- Default to Steer for supported providers and Queue otherwise; keep composer controls contained at narrow widths and increased zoom.
- Offer separate Queue, native Steer, and Interrupt modes. Reject unsupported providers without sending and preserve drafts. Explain that the existing Paseo API may interrupt if native steering is unavailable at runtime; no daemon changes are included.

## 0.5.6

- Align the pinned-project icon beside the project name, preserving a single compact row.
- Persist newly sent chat images in the BFF and show clickable thumbnails in conversation history, including queued messages and after restarts. Previously discarded images cannot be recovered.

## 0.5.5

- Compact the usage summary and apply the bottom safe-area inset only once, fixing the sidebar footer layout on iPhone home-screen apps.
- Preserve 44px touch targets for footer buttons and verify layout with a simulated iPhone safe area.

## 0.5.4

- Keep the active host filter visible when view options are collapsed. Click the host label to reopen filters, or clear it directly to show all hosts.

## 0.5.3

- Pin projects from the project menu to keep driver repositories above unpinned projects. Pinned projects retain their pin order as other projects become active.
- Project pins persist in the BFF, synchronize across devices, and survive project renames and restarts. Unpin restores normal activity ordering.

## 0.5.2

- Queue controls: pause/resume, move earlier, and confirm uncertain deliveries without resending. Sidebar badges and queue event streams replace periodic polling.
- Queue payloads are stored separately with atomic writes; legacy queues migrate automatically. Completed-message deduplication receipts are retained for 30 days.
- Read-only workspace Changes panel with expandable diffs and file-path copying.
- Full-history conversation search with paginated results and jumps to matching messages, including merged streaming replies.
- Guard concurrent queue delivery checks and ignore stale queue/search responses. Load diff contents only when expanded and clear stale diffs after failed refreshes.

## 0.5.1

- Turn-finished push notifications preview the latest agent reply instead of the thread
  title (usually the first prompt). Failed turns show their error when available.

- Queued messages and attachments are saved by the BFF and sent when the agent finishes,
  even after the browser closes or the device sleeps. Pending messages survive BFF restarts
  and are visible across signed-in devices. Edit text, remove, or interrupt from the queue.
- Uncertain deliveries pause the queue for review instead of automatically retrying.

## 0.5.0

### Sidebar

- Project rows follow Paseo: the fold chevron takes the project icon's place on hover
  (down when open, right when collapsed), and the actions on the right show only on hover.
- A project's ⋮ menu (or right-click) offers **Project settings…** and **Remove project…**.
  Removing archives the project's threads and removes it from the host's projects; files
  on disk are not touched.
- Project settings is Paseo's form for the project's `paseo.json` on its host: worktree
  setup and teardown commands, scripts (each edited in its own dialog, optionally run as a
  service) and metadata-generation instructions for branch names, commit messages and
  pull requests. Fields the form does not show are kept as they are, and saving never
  overwrites a `paseo.json` that changed on the host in the meantime.
- The pencil next to the project's name opens **Edit project**: rename it (blank returns to
  the derived name) and set its icon from an image file or an image or website URL, or go
  back to the automatic icon. The LitePaseo server downloads URL icons, since a browser
  cannot. Sidebar icons now show custom icons and refresh when one changes.

## 0.4.2

### Terminal

- Terminals open in the center as workspace tabs, alongside conversations and files.
  Switching back to the conversation keeps the terminal mounted.
- Unicode 11 character widths and WebGL rendering improve emoji, box drawing and
  Powerline symbols, with a DOM renderer fallback when WebGL is unavailable.
- Terminal code and styles load on demand; the new rendering addons add about 40 KB gzip.

### Conversation

- Thinking that is a single long line can be opened again. It showed cut off with "…" but
  did not expand, because only thinking with more than one line counted as expandable.

### Command line

- Commands such as `status`, `token`, `config` and `logs` start in about 0.06 s instead of
  0.3 s: the server code now loads only when the server itself starts.

## 0.4.1

### Task board

- A new task no longer links itself to whichever conversation was last open. Choose a
  conversation when adding the task (none by default), or link one later from the card.
- Cards name the conversation they link to, can be unlinked, and say when the conversation
  is no longer available.
- Tasks open in a detail view: rename them, write a Markdown description, add and delete
  comments, change the column or the linked conversation, or delete the task. Cards show a
  line of the description and the comment count.
- Task edits are saved per task, so two open tabs no longer overwrite each other's changes.

**Upgrading from 0.4.0:** existing tasks keep their columns and links. A task that was linked
automatically to the wrong conversation can now be unlinked from its card.

## 0.4.0

### Conversation

- Messages sent while a turn runs (the **Queue** setting, formerly Steer) wait in a list above
  the composer instead of appearing in the conversation. Each can be edited, removed, or sent at
  once with **Interrupt**; the rest go one per turn when the agent finishes. Queued messages
  stay in the open tab, which warns before closing while any are waiting.
- Code blocks and opened files are syntax highlighted (highlight.js, common languages, loaded
  on demand; very large text stays plain).
- Long conversations load earlier and newer messages as you scroll, and return to the live
  tail at the bottom, instead of asking for a click per page. Only about 150 rows stay mounted.
- Outline rail, as in Paseo: one tick per prompt along the left edge of a wide conversation.
  Resting on it previews the prompt; clicking jumps there, even far back in history.
- Rewind from a user message (hover it): rewind the conversation, the files, or both, as the
  agent's provider supports. The rewound prompt returns to an empty composer.
- Finished turns show Copy, the model, the finish time and how long the turn took, with icons,
  as in Paseo. User messages show their time and a copy button on hover.

### Settings without environment variables

- `litepaseo config` shows the port, listening address and push contact, and where each value
  comes from. `litepaseo config set <key> <value>` saves one; it applies on every start and is
  included in backups. `LITEPASEO_PORT`, `LITEPASEO_BIND` and `LITEPASEO_PUSH_SUBJECT` still
  work and override the saved value for that run.

### Notifications

- In Brave, turning notifications on no longer fails with a bare "push service error": Settings
  says to enable **Use Google services for push messaging** in `brave://settings/privacy`. Other
  browsers that cannot reach their push service get a short explanation too.

**Upgrading from 0.3.x:** no data migration; drafts, boards and settings are kept. The
outline rail needs a Paseo daemon with the prompt index (older daemons simply show no rail),
and Rewind appears only for providers that support it. The composer's **Steer** setting is
now called **Queue**: messages wait in this tab until the running turn ends.

## 0.3.1

### Faster voice input

- Voice input uploads audio while recording. Compatible services use Realtime transcription;
  file-only services transcribe phrases during pauses so earlier speech is processed before
  recording ends. Partial text appears above the composer; stopping inserts the final result.
- Cancel stops microphone capture and pending transcription. Voice sessions use one-use
  tickets, expire with sign-in sessions, and keep API credentials on the server.
- Completion logs include audio duration, first-text latency, and time from Stop to final
  text, without recording audio or transcript content.

### Sign-in hardening

- Fixed: with authenticator sign-in off, a bearer token in the `Authorization` header was checked
  without any limit on failed attempts. Bearer tokens now share the sign-in failure budget, and
  are accepted only on direct connections: never through Cloudflare Tunnel or another proxy,
  where only browser sign-in admits anyone. Upgrade if LitePaseo is reachable from the internet.
- `litepaseo token set` chooses your own access token (at least 16 characters, typed without
  echo or read from standard input); `litepaseo token rotate` replaces it with a new random one.
  Both take effect in the running server without a restart, sign out every browser, and end
  open streams that used the old token.
- New guide: [Protecting LitePaseo with Cloudflare Access](docs/cloudflare-access.md), including
  the bypass rule that keeps app install and notifications working.

**Upgrading from 0.3.0:** existing transcription settings and model selection are preserved.
Reverse proxies must allow WebSocket upgrades on `/api/dictation/stream`. Scripts that sent the
bearer token through a tunnel or proxy must sign in instead or run on the LitePaseo machine.

## 0.3.0

### Voice input, configured once in LitePaseo

- Add an OpenAI-compatible speech-to-text service once in **Settings → Voice input**: base URL,
  API key, model, the languages you speak, and vocabulary to spell correctly. The microphone
  then appears in the composer on every device and works for every host. Paseo daemons are
  no longer involved.
- `gpt-transcribe` is the default model. It receives `languages[]` and `keywords[]`. This fixes
  mixed-language dictation, such as `zh, en`, which Paseo's dictation cannot do because it
  always sends a single `language` that defaults to `en`. Whisper-style models (`whisper-1`,
  `gpt-4o(-mini)-transcribe`, Groq, local Whisper servers) receive one `language` and the
  vocabulary as a `prompt`. If a model rejects the language field, LitePaseo retries once with
  the other format.
- The API key stays on the LitePaseo server and is included in backups. Browsers see only its
  last four characters.

**Upgrading from 0.2.0:** voice input no longer uses each host's Paseo dictation settings
(`features.dictation` in `~/.paseo/config.json`). The microphone stays hidden until you set up
a transcription service in Settings → Voice input.

### Command line

- Commands in `litepaseo help` are grouped by purpose, and `litepaseo help <command>` or
  `<command> --help` describes options and examples. Unknown commands exit 2 and suggest a
  correction for typos.
- `-v`/`--version` prints the version. `litepaseo version` also shows Node.js, platform, data
  directory and the version of the running instance.
- `status` shows a readable summary (address, uptime, processes, restarts, last error). Add
  `--json` for scripts; it exits 3 when stopped. `start`, `status` and `version` warn when an
  upgrade needs a restart.
- `logs` supports `-n`/`--lines` and `-f`/`--follow`, and `--follow` continues across log
  rotation. `stop` waits until the instance has exited.

### Web

- Schedules and Hosts moved to icons in the sidebar footer. The Hosts icon shows a warning dot
  while any host is disconnected.
- On a phone, the sidebar footer and usage panel are reachable again, and schedule rows use
  the full width.
- Decorative motion advances once per second, together with the turn timer.
- The stop button in the composer has a larger glyph.

### Fixes

- The worker no longer crashes with "database is not open" when host updates arrive during
  shutdown.
