# Provider message delivery

LitePaseo pins `@getpaseo/client` and `@getpaseo/protocol` **0.21.1** and connects to Paseo daemons with varying capabilities.

## Current behavior

- **Queue**: When a host advertises both `agentMessageQueue` and `nonAgentMessageQueue` (Paseo 0.19+), LitePaseo uses the daemon's **native persistent queue** (`src/server/host-queue.ts`). On older hosts, LitePaseo falls back to its own in-process BFF queue (`src/server/send-queue.ts`), which waits until the observed turn becomes idle.
  - **Native host queue controls**: items can be withdrawn (to cancel or move back into the composer for editing) or promoted immediately (`Send now` via steer or interrupt). Pausing, reordering, and in-place editing are not supported on host-queued items.
  - **Local BFF queue controls**: items support edit, pause/resume, move up, remove, and send-now (interrupt).
- **Steer vs. Interrupt**: Native Claude, Codex, OpenCode, Pi, and OMP adapters expose **Steer** in addition to Queue and Interrupt (`src/server/message-delivery.ts`). ACP and unknown adapters expose Queue and Interrupt only. LitePaseo rejects explicit Steer for unsupported providers or when the agent is idle, initializing, or has no active turn.
- **Best-effort steering**: Paseo's `steer` request is best effort with interrupt-and-replace fallback inside the daemon when steering is unavailable for the current input or runtime state. LitePaseo cannot suppress that fallback once dispatched.
- **Failure handling**: Definite local rejections retain the draft and attachments; uncertain upstream outcomes (502) are not automatically retried so users can check the timeline/queue first.

## Adapter verification matrix (Paseo v0.15.3 baseline)

The native steering allowlist in `src/server/message-delivery.ts` is based on a source verification of **Paseo v0.15.3** (cross-checked against server 0.15.4 on 2026-11-15). This is source verification rather than a live test of every provider binary; a connected host can run a newer daemon or CLI version.

| Paseo provider / adapter | Litepaseo Queue | Native steering path | Interrupt path |
| --- | --- | --- | --- |
| `claude` | Yes | Yes, pushes into the live SDK input with next priority; unavailable for slash commands, compaction, missing stream, or stale turn | Yes |
| `codex` | Yes | Yes, app-server `turn/steer` with expected native turn ID; unavailable for slash commands, missing/stale turn, or definitive rejection | Yes |
| `opencode` | Yes | Yes, legacy `session.promptAsync`; newer runtime uses session prompt with `delivery: steer` | Yes |
| `pi` | Yes | Yes, Pi RPC `steer`; slash commands and older binaries rejecting that RPC are unavailable | Yes |
| `omp` | Yes | Yes, OMP RPC `steer`; slash commands and definitive rejection are unavailable | Yes |
| `copilot`, `cursor`, generic ACP providers | Yes | **No** in Paseo's ACP adapter; a `steer` request falls back to replacement | Yes, ACP `session/cancel` |
| Plugin providers and custom aliases | Yes | Unknown without resolving the actual adapter/session contract | Contract requires interrupt, but implementation must be verified before claiming support |

Provider source: [Claude](https://github.com/getpaseo/paseo/blob/v0.15.3/packages/server/src/server/agent/providers/claude/agent.ts), [Codex](https://github.com/getpaseo/paseo/blob/v0.15.3/packages/server/src/server/agent/providers/codex-app-server-agent.ts), [OpenCode legacy](https://github.com/getpaseo/paseo/blob/v0.15.3/packages/server/src/server/agent/providers/opencode-agent.ts), [OpenCode v2](https://github.com/getpaseo/paseo/blob/v0.15.3/packages/server/src/server/agent/providers/opencode/v2/turns.ts), [Pi](https://github.com/getpaseo/paseo/blob/v0.15.3/packages/server/src/server/agent/providers/pi/agent.ts), [OMP](https://github.com/getpaseo/paseo/blob/v0.15.3/packages/server/src/server/agent/providers/omp/agent.ts), [ACP](https://github.com/getpaseo/paseo/blob/v0.15.3/packages/server/src/server/agent/providers/acp-agent.ts). See each adapter's `steerActiveTurn` and `interrupt` methods. ACP has no `steerActiveTurn` implementation.

The registry maps `copilot` and `cursor` to ACP adapters. Custom providers may extend a native provider or `acp`; the display ID alone does not identify their implementation. Plugin registrations can also supply provider implementations. See [provider registry](https://github.com/getpaseo/paseo/blob/v0.15.3/packages/server/src/server/agent/provider-registry.ts). Current documentation likewise distinguishes native adapters and the ACP catalog, but does not publish a steering capability matrix: [Providers](https://paseo.sh/docs/providers.md).

## Capability and API limitations (v0.15.3 baseline)

`AgentSession.steerActiveTurn` is optional while `interrupt` is required by the server interface. `AgentCapabilityFlags` had no standardized `supportsSteering` or `supportsInterrupt` member in protocol 0.15.3. See [session interface](https://github.com/getpaseo/paseo/blob/v0.15.3/packages/server/src/server/agent/agent-sdk-types.ts) and [protocol flags](https://github.com/getpaseo/paseo/blob/v0.15.3/packages/protocol/src/agent-types.ts).
