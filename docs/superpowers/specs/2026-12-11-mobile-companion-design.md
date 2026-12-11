# Mobile companion and SDK sessions design (TSK-11)

## Goal

Let the owner start, monitor, and converse with Taskflow agent sessions from an iPhone over Tailscale without falling back to T3 Code.

To make phone usage practical, Taskflow adds a structured protocol session mode (`mode: "sdk"`) alongside its existing PTY CLI mode (`mode: "cli"`). Stage 1 ships the backend SDK session runtime (Claude Agent SDK, Codex app-server, ACP), minimal desktop and TUI listing with close support, Tailscale HTTPS access with revocable origin-bound mobile pairing, a shared React session renderer package, and a mobile companion web app (PWA) served by the Taskflow backend. Stage 2 plugs the same session renderer into the desktop UI and adds a default CLI/SDK mode setting plus a Shift+Click override.

## Scope and non-goals

### Stage 1 (mobile companion MVP)

1. Backend structured session runtime (`mode: "sdk"`) integrated into Taskflow's existing `Task.sessions`, `Project.sessions`, and `master.json` ownership and persistence model.
2. Three concrete SDK drivers covering five of Taskflow's six agents:
   - `claude`: `@anthropic-ai/claude-agent-sdk` (using the user's installed `claude` binary via `pathToClaudeCodeExecutable`).
   - `codex`: `codex app-server` over newline-delimited JSON-RPC stdio.
   - `opencode`, `kimi`, `antigravity`: shared ACP (Agent Client Protocol) v1/v2 JSON-RPC stdio driver (`opencode acp`, `kimi acp`, `agy acp`).
3. Minimal desktop UI and TUI handling for SDK sessions: listed in sidebar badges and workspace tabs with live status dots and close support, rendering a lightweight status placeholder pane instead of a terminal.
4. Tailscale HTTPS reverse-proxy management (`tailscale serve`) with ownership tracking and revocable mobile device pairing (QR code + one-time code exchange + origin-bound bearer token + strict mobile principal allowlist + device revocation).
5. Shared `@taskflow/session-ui` workspace package (React 19, Tailwind v4, Zustand, Radix UI, `react-markdown`) selectively adapting clean MIT primitives from `t3code` (`33ee8713bd5d177395588e7016f64c027e4b4c8c`), carrying the upstream MIT license notice in both Electron distributed resources and the served PWA.
6. Mobile companion PWA (`packages/mobile`) served by the backend at `/mobile/`, supporting pairing, project and task browsing, task creation with worktree readiness handling, starting/resuming/closing SDK sessions, streaming chat, tool call inspection, interactive approvals and user-input questions, and a mobile git diff/commit sheet.

### Stage 2 (desktop SDK rendering and dual-mode controls)

1. Wire `@taskflow/session-ui` into desktop `packages/ui` to replace the Stage 1 placeholder pane, adding desktop integrations (clicking file paths opens Monaco via `openFileInApp`, "Open Diff" opens `ChangesPane` selected to that file, desktop shortcuts).
2. Add `general.defaultSessionMode: "cli" | "sdk"` (default `"cli"`) in Settings -> Defaults.
3. Add a Session Mode selector in the Shift+Click `AgentOptionsDialog` / `AgentOptionsPanel`, letting the user launch either CLI (terminal) or SDK (chat) per session.

### Explicit non-goals

- **No cloud relay, Cloudflare tunnels, or third-party auth.** The owner confirmed Tailscale is sufficient. All remote phone traffic runs over Tailscale HTTPS to the backend's loopback listener.
- **No Effect-TS or `@pierre/words` WASM.** Taskflow stays pure Bun + TypeScript + Zustand + `react-markdown` + Radix UI.
- **No native iOS / Expo app in this plan.** A Tailscale-hosted PWA eliminates Xcode provisioning expiry (7-day personal team profiles), avoids maintaining two UI stacks, updates in lockstep with the backend, and shares 100% of `@taskflow/session-ui` with desktop Stage 2. Because mobile auth uses an origin-bound bearer token (`Authorization: Bearer` + WS subprotocol), a thin native shell (for APNs push or Live Activities) can connect later without changing the protocol.
- **No Pi SDK driver in Stage 1.** Pi uses `--mode rpc` rather than ACP. `supportsSdkMode("pi")` returns `false`; Pi stays CLI-only until a Pi RPC driver is added later.
- **No SDK mode for flows, schedules, remote agent, shells, or editors.** Flows, schedules, TUI launches, and HTTP automation routes rely on CLI completion semantics and PTY logs; they always launch in `"cli"` mode.

## Architecture decisions

### 1. Unified session ownership, lock-safe teardown, and `SessionMode`

Add `SessionMode = "cli" | "sdk"` to `@taskflow/shared` (`packages/shared/src/types/agent.ts`):

- `SDK_SUPPORTED_AGENT_TYPES = ["claude", "codex", "opencode", "kimi", "antigravity"] as const`
- `supportsSdkMode(value: unknown): value is SdkAgentType`
- `SessionRef` (`packages/shared/src/types/task.ts`) gains `mode?: SessionMode`. Omitted means `"cli"`, preserving backwards compatibility with every existing stored task, project, and master session record.
- `SessionCreatePayload` (`packages/shared/src/types/ws.ts`) gains `mode?: SessionMode`. `SessionCreateResponse` returns `{ sessionId: string; mode: SessionMode }`. Inside `session-lifecycle.ts`, keep `createSession(...) => Promise<string>` compatible for internal callers and add `createSessionWithMeta(...) => Promise<{ sessionId: string; mode: SessionMode }>` for `handlers/session.ts`.
- Authoritative mode & options contract in `session-lifecycle.ts`:
  - **Initial launch:** persist the effective merged `agentOptions` on `SessionRef`.
  - **Resume:** always uses `resumeSession.mode ?? "cli"` and restores the saved `resumeSession.agentOptions` verbatim (never re-merging newer `settingsToAgentOptions` defaults over fields the original session left unset), along with saved `cwd`, `agentHomeDir`, and `nativeSessionId`.
  - **New sessions:** `shell`, `editor`, `flow`, `remoteControl`, `internal`, TUI launches (`controller.ts`, `action-runner.ts`, `app.ts`), and HTTP `POST /api/sessions` automation pin `mode: "cli"`; explicitly requesting `mode: "sdk"` on any unsupported type throws an error.
  - **New interactive desktop WS launches:** effective mode is `opts.mode ?? settings.general.defaultSessionMode ?? "cli"` (falling back to `"cli"` when `!supportsSdkMode(type)` and `opts.mode` was omitted).
  - **Mobile launches:** validated strictly to `mode: "sdk"`, `supportsSdkMode(type)`, active task/project owner, and NO caller-supplied `cwd` or `initCommand`.
  - **Pending worktree guard & init failures:** `TaskWorktree` (`packages/shared/src/types/task.ts`) gains optional `setupError?: string`. If a task has `worktree.enabled && !worktree.path`, SDK launches are rejected (`"Task worktree is still being prepared"` or the `setupError` reason). In `worktree-setup.ts`, on worktree creation error, nonzero init exit code, OR 5-minute init timeout (after stopping the init PTY session and awaiting its exit), persist `setupError` while leaving `worktree.path: null` and broadcast `TASK_UPDATED`. Both desktop (`packages/ui/src/components/sidebar/pending-task-starts.ts`) and Mobile Companion cancel queued auto-starts when `task.worktree.setupError` is set and require an explicit user choice before launching in the main checkout.
  - **Initial prompt:** when `prompt` is supplied on `SESSION_CREATE` in SDK mode, `SdkSessionManager` starts the first turn with that prompt immediately after driver startup.
- **Lock-safe owner cleanup, migration, and cross-platform graceful shutdown:**
  - Never acquire `sessionQueue` while holding `TaskStore.withOwnerLocks` (since `moveSession` acquires `sessionQueue` -> `withOwnerLocks`, nesting the reverse order deadlocks). Every in-flight launch also registers under `startingByOwner` using the same owner fence before asynchronous spawn. `session-lifecycle.ts` provides a two-phase `drainOwnerSessionsForRemoval(ownerKeys)`:
    1. Under the owner lock, insert `ownerKeys` into `removingOwners` (rejecting new launches and moves touching those owners) and snapshot BOTH persisted `sessionIds` AND in-flight `startingByOwner` handles.
    2. Release the owner lock, settle/cancel all in-flight starts, and `await Promise.all(sessionIds.map((id) => stopSession(id)))` (refuses new prompts, cancels pending requests, awaits driver/PTY teardown via `process-stopper.ts`, drains `.sdk.jsonl` queue).
    3. Reacquire the owner lock to clear refs and archive/delete the owner record, releasing `removingOwners` in `finally`.
  - Used consistently across WS and HTTP task archive, task delete, project remove (including desktop `handlers/project.ts` `MSG.PROJECT_REMOVE`), and subtask cascades.
  - `DataDirMigrator`'s `findBusyReason` (both early and post-gate checks in `handlers/settings.ts`) counts starting, running, and closing SDK sessions alongside PTYs and flows.
  - **Cross-platform graceful shutdown (macOS, Linux, Windows):** Electron main calls an authenticated local-only `POST /api/system/shutdown` on quit and waits up to 5 s for `backendProcess` to exit cleanly before falling back to `backendProcess.kill()` (avoiding Windows `TerminateProcess` bypassing shutdown handlers). Inside backend shutdown: fence new launches (`acceptingLaunches = false`), settle/cancel in-flight `startingSessionIds` and `movesInFlight`, mark live agent refs `"interrupted"`, close PTYs and SDK drivers, and drain both PTY and SDK queues before exit.

### 2. SDK domain model and wire protocol

All shared SDK types live in `packages/shared/src/types/sdk.ts` (re-exported from `packages/shared/src/index.ts`).

#### Canonical turn items (`SdkTurnItem`)

Every item carries `{ id: string; turnId: string; createdAt: string; kind: ... }`:

| `kind` | Key fields |
|---|---|
| `user_message` | `text: string; textTruncated?: boolean` |
| `assistant_message` | `text: string; textTruncated?: boolean; streaming: boolean` |
| `reasoning` | `text: string; textTruncated?: boolean; streaming: boolean` |
| `command_execution` | `command: string; cwd?: string; status: SdkItemStatus; output: string; outputTruncated?: boolean; exitCode?: number \| null` |
| `file_change` | `path: string; operation: "create" \| "edit" \| "delete" \| "rename"; additions?: number; deletions?: number; diff?: string; diffTruncated?: boolean; status: SdkItemStatus` |
| `file_read` | `path: string; startLine?: number; endLine?: number; content?: string; contentTruncated?: boolean; status: SdkItemStatus` |
| `file_search` | `query: string; pattern?: string; matches?: SdkFileSearchMatch[]; totalMatches?: number; status: SdkItemStatus` |
| `tool_call` | `toolName: string; inputSummary?: string; inputJson?: string; output?: string; outputTruncated?: boolean; status: SdkItemStatus` |
| `proposed_plan` | `markdown: string; markdownTruncated?: boolean; streaming: boolean; status: "proposed" \| "approved" \| "rejected"` |
| `todo_list` | `items: { id?: string; text: string; status: "pending" \| "in_progress" \| "completed" }[]` |
| `error` | `message: string; code?: string` |

Where `SdkItemStatus = "running" | "completed" | "failed"`.

#### Interactive requests (`SdkPendingRequest`)

- `approval`: `{ requestId, sessionId, turnId, kind: "approval", requestKind: "command" | "file_change" | "file_read" | "tool" | "permission" | "plan", title, detail?, command?, filePath?, createdAt, options: SdkApprovalDecision[] }` where `SdkApprovalDecision = "allow_once" | "allow_session" | "allow_always" | "deny"` (`"allow_session"` is offered ONLY when the driver guarantees session-only scope; `"allow_always"` is used when an ACP agent exposes a persistent/agent-scoped always option rather than mislabeling it as session-only).
- `user_input`: `{ requestId, sessionId, turnId, kind: "user_input", createdAt, questions: SdkUserInputQuestion[] }`.

#### Flat persistence layout and crash repair

Taskflow stores PTY history flat under `config.sessionLogsDir` as `<ownerId>--<sessionId>.jsonl` (`packages/backend/src/services/task-store.ts:174-275`). SDK transcripts use the same flat directory with a distinct suffix: `<ownerId>--<sessionId>.sdk.jsonl`.

- One shared parser `parseSessionHistoryFile` handles `.sdk.jsonl` before `.jsonl` across `repairMovedSessions`, `sweepOrphanSessionLogs`, `moveSessionHistory`, `deleteSessionHistory`, `deleteSessionHistories`, and owner-wide cleanup.
- Every SDK log append, native ID patch, move, close, and exit handler runs through `sessionLifecycle`'s `sessionQueue`.
- Streaming deltas (`item.delta`) coalesce on a 40 ms window (`TextDeltaCoalescer`) in memory and are **not** written per token to `.sdk.jsonl`. Items persist on start, at 4 KiB checkpoints during streaming, and on settlement/turn completion.
- Per-session `.sdk.jsonl` cap: 32 MiB.

#### Subscriptions, generation cursors, client buffer-merge, history paging, and frame budgets

`createServer` (`packages/backend/src/ws/server.ts`) gains:

- Multi-listener `onDisconnect(callback)` (`Set` of listeners so `sdkSessionManager.releaseClient` never overwrites `fileWatcher.releaseClient`).
- `sendToClient(clientId: string, event: WsEvent, opts?: { sdkSessionId?: string }): boolean` (with drain-based `MSG.SDK_SESSION_RESYNC`).
- `disconnectByMobileSession(mobileSessionId: string): void` and `disconnectAllMobileSessions(): void`.

Every live SDK session instance mints a fresh `generation: string` (UUID) on start/resume.

- **Subscribe & client buffer-merge (`MSG.SDK_SESSION_SUBSCRIBE`):**
  - Client begins buffering incoming `MSG.SDK_SESSION_EVENT` frames for `sessionId` BEFORE sending `MSG.SDK_SESSION_SUBSCRIBE` (`{ sessionId, afterGeneration?, afterSequence? }`).
  - Server registers the subscriber atomically before reading the cursor and returns either `{ kind: "delta", sessionId, generation, events, lastSequence }` (when `afterGeneration === current.generation` and gap <= 128 events / <= 512 KiB) or `{ kind: "snapshot", snapshot }`.
  - When the RPC response arrives, the client applies the snapshot/delta and then drains buffered events matching `generation` strictly in **contiguous** sequence order (`event.sequence === lastSequence + 1`), dropping any `<= lastSequence`. If any sequence gap (`event.sequence > lastSequence + 1`) is observed OR the server emits `MSG.SDK_SESSION_RESYNC`, the client MUST request a fresh full snapshot (omitting `afterSequence`) rather than advancing past a dropped frame (such as a dropped `request.opened`).
- **History paging (`MSG.SDK_SESSION_HISTORY_PAGE`):**
  - When a snapshot hits the 1 MiB encoded budget, it returns the latest window with `hasMoreHistory: true` and `historyCursor`. Clients fetch older retained pages via `MSG.SDK_SESSION_HISTORY_PAGE` (`{ sessionId, cursor, limitBytes? }`) returning `{ items, nextCursor, hasMore }`.
- **Whole-frame byte budgets:**
  - Every field (`output`, `diff`, `content`, `text`, `markdown`, request detail) is capped at 64 KiB on snapshots AND live `item.upsert` frames (`*Truncated: true`). Live `item.delta` chunks are split to <= 64 KiB per frame, and total encoded event/snapshot frame size is budgeted (default 1 MiB for snapshots, 256 KiB for live events).
  - `MSG.SDK_SESSION_ITEM_DETAIL` (`{ sessionId, itemId, field: "output" | "diff" | "content" | "text" | "markdown", offset?, limit? }`) returns bounded chunks (max 128 KiB per call) with `{ chunk, nextOffset, totalBytes }`.
- **Global lightweight status & authoritative pending-request sync:**
  - `MSG.SESSION_STATUS` carries optional `mode?: SessionMode`. `TrayStateTracker` gains `setExactSessionStatus(sessionId, status)`.
  - `MSG.SDK_PENDING_REQUESTS_CHANGED` broadcasts live changes; `MSG.SDK_PENDING_REQUESTS_LIST` returns the authoritative map on connect/reconnect.
- PTY-only WS requests (`SESSION_INPUT`, `TERMINAL_RESIZE`, `SESSION_SNAPSHOT`, `SESSION_HISTORY`) called against an SDK session return a clear error.

#### New `MSG` constants (`packages/shared/src/constants.ts`)

- `SDK_SESSION_SUBSCRIBE`, `SDK_SESSION_UNSUBSCRIBE`, `SDK_SESSION_RESYNC`, `SDK_SESSION_HISTORY_PAGE`, `SDK_SESSION_PROMPT`, `SDK_SESSION_INTERRUPT`, `SDK_SESSION_RESPOND_REQUEST`, `SDK_SESSION_SET_CONFIG`, `SDK_SESSION_ITEM_DETAIL`, `SDK_SESSION_EVENT`, `SDK_PENDING_REQUESTS_CHANGED`, `SDK_PENDING_REQUESTS_LIST`
- `MOBILE_STATUS`, `MOBILE_STATUS_CHANGED`, `MOBILE_PAIR_CREATE`, `MOBILE_DEVICES_LIST`, `MOBILE_DEVICE_REVOKE`, `MOBILE_DEVICES_REVOKE_ALL`

All additions are backwards-compatible additive message types and optional fields; `PROTOCOL_VERSION` stays `3`.

### 3. Driver architecture and scoped agent credentials

All drivers implement `SdkSessionDriver` (`packages/backend/src/services/sdk/types.ts`):

- **Scoped `TASKFLOW_API_TOKEN` for SDK child processes:** SDK child processes NEVER receive the backend's master desktop `apiToken`. Instead, `SdkSessionManager` mints an ephemeral, per-session random bearer token bound to `principal: "sdk-agent"` + `{ sessionId, owner: { taskId | projectId } }` (stored in memory). Every live SDK session tracks `associatedMobileSessionIds: Set<string>` updated whenever a mobile device creates, resumes, or controls (`prompt` / `respond-request` / `set-config`) that session — including desktop-started SDK sessions later controlled from mobile. The `sdk-agent` token is **mandatorily** revoked immediately on `stopSession` / session exit AND immediately whenever any associated mobile device is revoked (`revokeDevice` / `revokeAll`). `auth.ts` + `api/router.ts` restrict `principal === "sdk-agent"` strictly to HTTP `taskflow-cli` routes scoped to its own task/project (task read/log/attr, project read/attr, devserver add/remove), explicitly denying `/api/browser/*`, `/cdp/*`, `/api/settings*`, `/api/mobile/*`, `/api/system/*`, and all WebSocket upgrades.
- Every driver receives resolved `cwd`, merged `AgentLaunchOptions`, resolved account home/env (`CLAUDE_CONFIG_DIR` / `CODEX_HOME`, never mutating `HOME`), Taskflow session env (with the scoped `sdk-agent` token), `PATH` from `buildShellPath()`, and Taskflow's system prompt + project context block.
- Every driver records its child PID (and start time where supported) at spawn so `force: true` interrupts and `stopSession` reliably tear down the full process tree via `process-stopper.ts`.
- Graceful interrupts use a 10-second deadline before offering `force: true` escalation.

#### Claude Agent SDK driver (`claude`)

- Pin and verify a compatible `@anthropic-ai/claude-agent-sdk` + installed `claude` CLI pair; always pass `pathToClaudeCodeExecutable`.
- Executable resolver (`claude-executable.ts`, adapted from `t3code/apps/server/src/provider/Drivers/ClaudeExecutable.ts`): resolves `claude` on `buildShellPath()`; on Windows resolves `.cmd`/`.bat`/`.ps1` shims to native `claude.exe` or a `.js` entry point (`cli.js`). For a `.js` entry point, pass SDK runtime name `executable: "node"` (or `"bun"`) AND spawn the resolved absolute interpreter path with `[cliJsPath, ...args]` inside the tracked `spawnClaudeCodeProcess` hook (which also records child PID for `process-stopper.ts`).
- Compiled-binary verification: Section 2's smoke test exercises `query()` from the compiled `taskflow-backend` binary for both native executable and `.js` shim launch paths.
- `canUseTool` policy:
  - `AskUserQuestion` -> canonical `user_input` request -> returns `{ behavior: "allow", updatedInput: { ...input, answers }, toolUseID }`.
  - `ExitPlanMode` -> emits `proposed_plan` item AND opens an interactive `approval` request (`requestKind: "plan"`, options `["allow_once", "deny"]`). "Approve & implement" returns `{ behavior: "allow", updatedInput: input }` so Claude exits plan mode; "Request changes" denies with user feedback.
  - Other tool approvals -> filter SDK `suggestions` strictly to `destination === "session"`. Offer `"allow_session"` ONLY when filtered session-scoped suggestions are non-empty; otherwise offer `["allow_once", "deny"]`.

#### Codex app-server driver (`codex`)

- Reuses `JsonRpcStdioClient` with `includeJsonRpcHeader: false` (Codex omits `"jsonrpc": "2.0"` on stdio envelopes; incoming reader accepts both).
- Spawns `[codexBin, "app-server", "-c", "thread_unload_delay_secs=0"]` with `CODEX_HOME = ctx.accountHomeDir` (re-applied on resume).
- Handshake: `initialize` with `{ clientInfo: { name: "taskflow", version }, capabilities: { experimentalApi: true } }` -> `initialized` notification.
- Schema-checked policy & encoders verified against `codex app-server generate-json-schema --experimental` (recording the generating CLI version in the fixture):
  - `thread/start`: `cwd`, `model`, `sandbox`, `approvalPolicy`, `approvalsReviewer` (`"user"` for interactive policies `"untrusted"` / `"on-request"` so Codex does not route approvals to `auto_review`), `developerInstructions`.
  - `thread/resume`: `threadId`, `cwd`, plus schema-supported policy fields (`sandbox`, `approvalPolicy`, `approvalsReviewer`, `model`).
  - `turn/start`: `threadId`, `input`, `model`, `effort`, `approvalPolicy`, `approvalsReviewer`, `sandboxPolicy` (picking up live `setConfig` updates from the composer).
  - Separate response encoders for command/file approvals (`{ decision }`), permission grants (`{ permissions, scope }`), and `requestUserInput` (`{ answers }`), plus `serverRequest/resolved` notification cleanup.

#### ACP driver (`opencode`, `kimi`, `antigravity`)

- Reuses `JsonRpcStdioClient` with `includeJsonRpcHeader: true` (`"jsonrpc": "2.0"`).
- Separate v1 and v2 codecs negotiated by **capabilities and returned config option IDs**:
  - v1 capability paths: `agentCapabilities.loadSession`, `agentCapabilities.sessionCapabilities`. Turn completion: `session/prompt` RPC response ends the turn (`stopReason`).
  - v2 capability paths: `capabilities.session` (and `replayFrom` on `session/resume`, handling `state_update` notifications explicitly). Turn completion: `session/prompt` response acknowledges prompt insertion; a subsequent `state_update` with `state: "idle"` (whose `reason` field is optional) ends foreground turn execution.
  - v1 `session/load` passes required `{ sessionId, cwd, mcpServers: [] }` and suppresses replayed history until the `session/load` RPC response resolves (never an idle-gap timer).
  - Config changes prefer `session/set_config_option` by returned option ID (`model`, `thought_level`/`thinking`, `mode`), falling back to `session/set_model` / `session/set_mode` only when config options are absent.
- System prompt injection shares instruction-file construction decoupled from OpenCode's CLI `permission: "allow"` override so ACP `session/request_permission` callbacks are never bypassed.
- Permission mapping preserves opaque ACP option IDs: maps `allow_once` -> `"allow_once"`, `reject_*` -> `"deny"`, and maps `allow_always` -> `"allow_always"` (or `"allow_session"` ONLY where an agent fixture proves session-only scope). Workspace containment (`workspace-guard.ts`) applies to client-mediated operations; under workspace-scoped auto-approval, any out-of-workspace OR path-unknown request prompts the user.
- Fixtures capture initialize, resume, and permission exchanges from all three installed CLIs (`opencode acp`, `kimi acp`, `agy acp`).

### 4. Tailscale HTTPS, origin-bound mobile auth, and principal boundaries

Taskflow's backend continues to bind strictly to `127.0.0.1` (`resolveBackendHost()` never relaxes).

#### Settings (`AppSettings.mobileAccess`)

```ts
export interface MobileAccessSettings {
    enabled: boolean;
    tailscalePort: number; // default 443; configurable (e.g. 8443) if another app holds 443
}
```

#### `TailscaleServeService` (`packages/backend/src/services/tailscale-serve.ts`)

Adapted in plain Bun TypeScript from `t3code/packages/tailscale/src/tailscale.ts`:

- Startup reconciliation runs strictly AFTER `server.start()` resolves the bound `serverPort`.
- All state transitions (`enable`, `disable`, `reconcile`, port change, `shutdown`) are serialized through an internal queue; `reconcile` is idempotent on unrelated settings writes.
- **Explicit ownership record & bound loopback target:** derives the Serve proxy target from the actual bound loopback host and port via `backendHttpOrigin(serverPort)` (supporting both IPv4 `127.0.0.1` and IPv6 `[::1]` when `TASKFLOW_HOST=::1`). Persists Taskflow's owned Serve binding to `<baseDir>/tailscale-serve-<instanceId>.json` (`{ magicDnsName, servePort, targetOrigin, backendUid, updatedAt }`). A Serve mapping on `servePort` is considered `"ours"` ONLY when it positively matches our recorded ownership file (`magicDnsName` + `targetOrigin` + `servePort`). Any unknown target (live **or** dead!) is treated as `diagnostic: "port-conflict"` — Taskflow never silently overwrites another temporarily-stopped app's Serve mapping.
- **Provisional probe authority:** during `enable()`, sets `provisionalProbeAuthority = { authority }` admitting ONLY non-upgrade `GET /` on that exact `host:port` while probing `https://<authority>/` (up to 5 retries, 1 s apart) against `backendBanner(identity)`. Promotes to active on match; rolls back Serve route and clears provisional authority on failure.
- `disable()` and `shutdown()`: immediately clear active authority, close all mobile WebSockets (`disconnectAllMobileSessions()`), and run `tailscale serve --https=<servePort> --set-path=/ off` + remove the ownership record ONLY when `/` still positively matches our recorded mapping.

#### Origin-bound mobile bearer auth & principal allowlist (`auth.ts`, `ws/router.ts`, `api/router.ts`, `mobile-auth.ts`)

**Why origin-bound bearer tokens instead of cookies:** Browsers scope cookies by hostname+path (RFC 6265 §8.5), NOT by port — a cookie issued on `https://mac.tailnet.ts.net:8443` would be sent to another app running on `:443`. By contrast, `localStorage` is strictly isolated by full origin (`scheme + host + port`), and explicit `Authorization: Bearer` / WS subprotocol headers have zero CSRF surface and work identically for future native clients.

- **Pairing flow (`MobileAuthService`, `packages/backend/src/services/mobile-auth.ts`):**
  - Desktop clicks "Pair Mobile Device" -> WS `MSG.MOBILE_PAIR_CREATE` -> mints 32-byte base64url code (SHA-256 hashed in memory, 5 min TTL, max 5 active), returns `{ code, url: "https://<authority>/mobile/pair#code=<code>", expiresAt }`.
  - Phone opens link -> SPA reads `#code=...`, strips it immediately via `history.replaceState`, sends `POST /api/mobile/pair/exchange` (`{ code, deviceName }`, rate-limited 10 attempts/min).
  - Backend atomically consumes the code, persists a revocable `MobileSessionRecord` (`id`, `deviceName`, `tokenHash`, `createdAt`, `lastSeenAt`, `expiresAt` = +90 days) in `<baseDir>/mobile-sessions-<instanceId>.json` (mode `0600` via `writeFileAtomic`), and returns `{ ok: true, token: mobileToken, device }` over HTTPS.
  - PWA stores `mobileToken` in origin-scoped `localStorage`, sends `Authorization: Bearer <mobileToken>` on mobile HTTP routes, and offers `Sec-WebSocket-Protocol: ["taskflow", "taskflow.mobile.<mobileToken>"]` on WS upgrades (server replies `Sec-WebSocket-Protocol: taskflow`, never echoing the token; rejects `taskflow.mobile.*` offered without `taskflow`).
  - `/mobile/*` responses carry a strict `Content-Security-Policy` (`default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self' wss: ws:; img-src 'self' data: blob:; frame-ancestors 'none'`).

`AuthVerdict` separates dispatch cleanly:
- `{ ok: true; kind: "identity-probe" }` -> non-upgrade `GET /` only -> returns `200 backendBanner(identity)`.
- `{ ok: true; kind: "mobile-public" }` -> ONLY `GET /mobile`, `GET /mobile/*` (non-upgrade), and `POST /api/mobile/pair/exchange` (active only when Tailscale active or `TASKFLOW_DEV=1` dev mobile enabled).
- `{ ok: true; kind: "authenticated"; principal: "local" }` -> full desktop/TUI/CLI/CDP surface.
- `{ ok: true; kind: "authenticated"; principal: "mobile"; mobileSessionId: string }` -> mobile bearer/subprotocol surface.
- `{ ok: true; kind: "authenticated"; principal: "sdk-agent"; sessionId: string; owner: SessionOwnerRef }` -> scoped SDK child `taskflow-cli` surface.

Strict mobile boundary rules:
1. **Exact `host:port` authority & origin:** When Tailscale access is active, Host must match exact `magicDnsName` + configured port (`host:port` for non-443, `host` or `host:443` for 443). Mobile requests carrying `Origin` must match exact `https://<authority>` (or `http://localhost:5174` / same loopback origin under `TASKFLOW_DEV=1`); `file://` and `null` are rejected for mobile auth.
2. **Explicit mobile HTTP & WS allowlist:**
   - HTTP allowed for `principal === "mobile"`: `GET /api/mobile/auth/status`, `POST /api/mobile/auth/logout` (plus public `POST /api/mobile/pair/exchange` and `GET /mobile/*`). All other `/api/*` routes (including `/api/browser/*`, `/api/file/raw`, `/api/flow/artifact/*`, `/api/settings*`, `/api/sessions*`, `/api/system/*`) and all `/cdp/*` routes return `403`.
   - WS allowed for `principal === "mobile"` (checked in `Router.handle` with synchronous revocation/expiry/enabled re-check on every dispatch):
     - Read: `SYSTEM_INFO`, `PROJECT_LIST`, `TASK_LIST`, `TASK_LIST_ARCHIVED`, `AGENTS_LIST`, `SETTINGS_GET`, `CODEX_MODELS`, `OPENCODE_MODELS`, `KIMI_MODELS`, `ANTIGRAVITY_MODELS`, `SDK_PENDING_REQUESTS_LIST`, `GIT_STATUS`, `GIT_DIFF_FILE`, `GIT_DIFF_FILE_CONTENT`.
     - Scoped write/actions with strict schema validation:
       - `TASK_CREATE`: rejects caller-supplied `initCommand` (always derives from `project.defaultInitCommand` on backend); validates active `projectId`.
       - `SESSION_CREATE`: rejects caller-supplied `cwd`, `shell`, `editorId`, `filePath`, `line`, `master: true`; requires active task/project owner, `mode: "sdk"`, and `supportsSdkMode(type)`.
       - `SESSION_RESUME`, `SESSION_CLOSE`, `SESSION_RENAME`, and all `SDK_SESSION_*`: require target session to be an SDK session currently owned by an active task or project (never `master`, never archived, never CLI).
       - `GIT_STAGE`, `GIT_UNSTAGE`, `GIT_COMMIT`, `GIT_PUSH`.
     - Denied to `principal === "mobile"`: `SETTINGS_UPDATE`, `SETTINGS_UPDATE_DATA_DIR`, `MOBILE_*`, `BROWSER_*`, `DEV_SERVER_*`, `FLOW_*`, `SCHEDULE_*`, PTY messages, `TASK_DELETE`/`ARCHIVE`, `PROJECT_ADD/REMOVE/UPDATE`, `MASTER_SESSIONS_LIST`.
   - **Owner-scoped mobile broadcasts, direct subscriptions & pending-request lists:** `ws/server.ts` filters broadcasts sent to `principal === "mobile"` sockets by event type AND current owner scope (suppressing `TERMINAL_OUTPUT`, `BROWSER_*`, `DEV_SERVER_*`, `SYSTEM_CLIENTS`, and any `SESSION_STATUS` / `SESSION_EXITED` / `SDK_PENDING_REQUESTS_CHANGED` belonging to `master` or non-active sessions). `SdkSessionManager` applies the same current-owner check on direct `sendToClient` transcript delivery and `SDK_PENDING_REQUESTS_LIST` responses for `principal === "mobile"`, and immediately unsubscribes all mobile subscribers whenever `moveSession` moves a session to `master` or another ineligible scope.
3. **Immediate revocation & disablement:** Revoking a device, session expiry, or disabling `mobileAccess` immediately invalidates the token for synchronous dispatch checks AND closes live sockets with `4401`.

### 5. Shared UI (`@taskflow/session-ui`) and Mobile Companion PWA (`packages/mobile`)

#### `@taskflow/session-ui`

- Pure React 19 + Tailwind v4 + Zustand + Radix UI + `react-markdown`.
- Selectively adapts small MIT primitives from `t3code` (`33ee8713bd5d177395588e7016f64c027e4b4c8c`), with file-top attribution (`// Adapted from t3code (MIT, https://github.com/pingdotgg/t3code, 33ee8713): <path>`) AND an upstream MIT license notice (`THIRD_PARTY_LICENSES.md` in Electron resources + `/mobile/THIRD_PARTY_LICENSES.txt` served with the PWA):
  - `markdownStreamBlocks.ts` + `markdownFragments.ts` (memoized completed-block rendering so only the trailing active block re-parses during streaming).
  - `WorkLog.tsx`, `FileReadResult.tsx`, `FileSearchResults.tsx`, `CommandOutputPanel.tsx`, `DiffStatLabel.tsx`, approval/user-input card layouts.
- Injects `SdkTransport` (`sendRequest`, `subscribeEvents`, `onReconnect`) and implements subscribe/resync event buffering + sequence merge + `MSG.SDK_SESSION_HISTORY_PAGE` loading.

#### Mobile Companion PWA (`packages/mobile`)

- Vite + React 19 + Tailwind v4 (`@theme inline` semantic token mappings + `@source "../../../session-ui/src";`), built with `base: "/mobile/"` to `packages/mobile/dist` (including `THIRD_PARTY_LICENSES.txt`).
- Packaged via global `extraResources` in `electron/package.json` (`from: "../packages/mobile/dist"`, `to: "mobile"`), built in every real root and Electron packaging/dist/portable/publish script, and passed via `TASKFLOW_MOBILE_DIR` in `electron/src/backend-manager.ts`.
- Connection recovery: uses `@taskflow/shared/remote/reconnect-policy`, `visibilitychange`, `online`, and 15 s heartbeat; after any failed WebSocket handshake, probes `GET /api/mobile/auth/status` with its Bearer token to distinguish revoked/expired pairing (`401` or `authenticated: false` -> clear token and route to Pair screen) from an unreachable backend (network error -> keep reconnecting).
- New Task with worktree auto-start: subscribes before `TASK_CREATE`, waits for `TASK_UPDATED` with `worktree.path`, and aborts auto-start with an error banner if setup fails or times out (requiring an explicit user launch choice).
- Mobile Git Sheet: uses `MSG.GIT_STATUS`, `MSG.GIT_STAGE` / `MSG.GIT_UNSTAGE` (with `repoPath` and repo-relative `filePath`), `MSG.GIT_DIFF_FILE`, `MSG.GIT_DIFF_FILE_CONTENT`, and `MSG.GIT_COMMIT` with explicit `includeUnstaged: false` for staged commits.

### 6. Stage 2: Desktop SDK rendering and CLI/SDK mode controls

- Replaces `SdkSessionPlaceholderPane` in `packages/ui/src/components/workspace/TabContent.tsx` with `SdkSessionPane`, backed by `connection-registry.ts` (`sendRequest`, `onEvent`, `onStatusChange`), `openFileInApp` (`packages/ui/src/lib/open-file.ts`) for clickable file paths, and a file-selection input on `ChangesPane` for "Open Diff".
- Adds `defaultSessionMode: SessionMode` (default `"cli"`) to `GeneralSettings` (defaults, disk read/normalization, and section update in `settings-store.ts`), exposed in **Settings -> Defaults** directly under "Default Agent".
- Adds a **Session Mode** selector to `AgentOptionsPanel.tsx` (shown only in Shift+Click `AgentOptionsDialog` when `!headless && supportsSdkMode(agentType)`), propagating `mode` through `AgentDropdownMenu` -> `Workspace.handleNewTab` -> `sessionStore.createSession` -> `MSG.SESSION_CREATE`.
- `sessionStore.createSession` sets the optimistic tab's `sessionMode` from `SessionCreateResponse.mode` so SDK launches never flash a `TerminalPane`.

## Amendments

- **2026-12-11 (Round 1 review, `gpt-6.2-sol`):** Confirmed all 4 blockers, 10 majors, and 3 minors (`reviews/round-1-triage.md`). Added mobile principal allowlist, provisional Tailscale probe authority, split `AuthVerdict`, pending-worktree launch guard, awaited `stopSession`, `SessionCreateResponse.mode`, flat `<ownerId>--<sessionId>.sdk.jsonl` with `repairMovedSessions`, stream `generation` + `SDK_SESSION_RESYNC` + multi-listener `onDisconnect` + `SDK_PENDING_REQUESTS_LIST`, Codex permission-grant schema / `experimentalApi` / omitted `jsonrpc`, capability-driven ACP with RPC-bounded v1 replay, interactive Claude `ExitPlanMode` & session-scoped `allow_session`, TUI `SessionController` guard, mobile Git `includeUnstaged: false` & `GIT_DIFF_FILE`, and upstream MIT notice.
- **2026-12-11 (Round 2 review, `gpt-6.2-sol`):** Confirmed all 4 blockers, 9 majors, and 2 minors (`reviews/round-2-triage.md`). Added mobile schema rejection of caller `initCommand`/`cwd`/`master` and owner-scoped broadcasts; replaced desktop `apiToken` in SDK child processes with ephemeral per-session `sdk-agent` scoped tokens; replaced mobile cookie auth with origin-bound `localStorage` Bearer + WS subprotocol `taskflow.mobile.<token>` + strict CSP (eliminating RFC 6265 cross-port cookie leakage); redesigned owner cleanup as lock-safe two-phase `drainOwnerSessionsForRemoval` avoiding `withOwnerLocks`/`sessionQueue` deadlock; made worktree init timeout stop the init shell and fail cleanly; added authenticated `POST /api/system/shutdown` for Windows graceful quit; pinned TUI/action-runner to `"cli"` and persisted verbatim `agentOptions` for resume; added client subscribe buffer-merge, `MSG.SDK_SESSION_HISTORY_PAGE`, and whole-frame byte budgets; fixed Claude Windows JS shim `executable` + `spawnClaudeCodeProcess` hook; added Codex `--experimental` schema flag and aligned `thread/resume` policy; fixed ACP v2 capability paths (`capabilities.session`), `replayFrom`, `state_update`, and `"allow_always"` scope; added persisted Tailscale ownership file rejecting unknown dead targets and post-bind startup; fixed real packaging scripts + real Electron spawn check; moved `config.mobileDir` + `mobileAccess` test fixtures to S06 and served `THIRD_PARTY_LICENSES.txt` inside `/mobile/`.
- **2026-12-11 (Round 3 review, `gpt-6.2-sol`):** Confirmed all 2 blockers, 6 majors, and 2 minors (`reviews/round-3-triage.md`). Added current-owner enforcement on direct SDK transcript delivery, `SDK_PENDING_REQUESTS_LIST`, and mobile unsubscription on move to Master; made `sdk-agent` token revocation mandatory across mobile launch, resume, and control of desktop-started sessions; registered in-flight launches under `startingByOwner` in `drainOwnerSessionsForRemoval` and included desktop `handlers/project.ts`; added `TaskWorktree.setupError` cancelling pending starts on both timeout and nonzero init exit for mobile and desktop; required contiguous sequence advancement and fresh snapshot on gap or `SDK_SESSION_RESYNC`; added Codex `approvalsReviewer: "user"` on interactive policies; split ACP v1 `stopReason` vs v2 `state_update` (`state: "idle"`, optional reason) turn completion; required direct Electron packaging scripts to rebuild the current PWA + Windows quit verification; updated TUI `AppSettings` fixtures in S06/S10; derived Tailscale Serve proxy target from `backendHttpOrigin(serverPort)` for IPv6 `[::1]` support.
