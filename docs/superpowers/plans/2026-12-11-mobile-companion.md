# Mobile companion and SDK sessions implementation plan

> **For agentic workers:** Each section runs in a fresh session. Follow [`2026-12-11-mobile-companion/chain.md`](2026-12-11-mobile-companion/chain.md) and read [`handoff.md`](2026-12-11-mobile-companion/handoff.md) first.

**Goal:** Add structured SDK agent sessions (Claude Agent SDK, Codex app-server, ACP for OpenCode/Kimi/Antigravity), minimal desktop/TUI listing with close support, Tailscale HTTPS access with revocable origin-bound mobile pairing, a shared `@taskflow/session-ui` package, and a Mobile Companion PWA (`packages/mobile`) in Stage 1. Then bring `@taskflow/session-ui` into the desktop UI with a default CLI/SDK mode setting and a Shift+Click override in Stage 2.

**Architecture:** All design decisions, canonical schemas, auth rules, and non-goals live in the spec: [`docs/superpowers/specs/2026-12-11-mobile-companion-design.md`](../specs/2026-12-11-mobile-companion-design.md). No Effect-TS, no cloud relay, no native mobile app toolchain. Backend stays bound strictly to loopback (`resolveBackendHost()`, defaulting to `127.0.0.1` and supporting `::1`) and uses `tailscale serve` for HTTPS phone access.

**Tech stack:** Bun, TypeScript, Electron 45, React 19, Tailwind v4, Zustand, Radix UI, `react-markdown`, `@anthropic-ai/claude-agent-sdk`, `codex app-server`, ACP v1/v2, Tailscale Serve, happy-dom, bun:test.

**TaskTray:** `TSK-11`

## Sections

### Stage 1: Backend SDK runtime, Tailscale auth, minimal desktop/TUI, Mobile Companion PWA

| # | Section | File | Depends on | Ends with |
|---|---|---|---|---|
| 1 | Shared SDK types, flat `.sdk.jsonl` persistence, `SdkSessionManager`, lock-safe teardown & WS handlers | [01-sdk-session-core.md](2026-12-11-mobile-companion/01-sdk-session-core.md) | — | SDK sessions create/subscribe/history-page/prompt/approve/resume/move/stop against a fake driver; scoped `sdk-agent` tokens; flat `.sdk.jsonl` repairs/moves/deletes/sweeps; lock-safe owner teardown; Windows-safe `POST /api/system/shutdown`; init-timeout worktree failure |
| 2 | Claude Agent SDK driver (`claude`) | [02-driver-claude-sdk.md](2026-12-11-mobile-companion/02-driver-claude-sdk.md) | 1 | `ClaudeSdkDriver` streaming, thinking, session-scoped `canUseTool` approvals, `AskUserQuestion`, interactive `ExitPlanMode`, `CLAUDE_CONFIG_DIR`, compiled `query()` smoke tests (native + JS shim) green |
| 3 | Shared stdio JSON-RPC client & Codex app-server driver (`codex`) | [03-driver-codex-server.md](2026-12-11-mobile-companion/03-driver-codex-server.md) | 1 | `JsonRpcStdioClient` + `CodexAppServerDriver` streaming, separate command/file/permission/user-input encoders validated against `codex app-server generate-json-schema --experimental`, `CODEX_HOME`, resume & live `setConfig` |
| 4 | ACP v1/v2 driver (`opencode`, `kimi`, `antigravity`) | [04-driver-acp.md](2026-12-11-mobile-companion/04-driver-acp.md) | 3 | Capability-driven v1/v2 `AcpDriver` over `opencode acp`, `kimi acp`, `agy acp`, RPC-bounded v1 replay, v2 `replayFrom`/`state_update`, opaque permission option IDs + workspace guard, initialize/resume/permission fixtures from all 3 CLIs |
| 5 | Minimal Desktop UI & TUI SDK session support | [05-desktop-tui-minimal-sdk.md](2026-12-11-mobile-companion/05-desktop-tui-minimal-sdk.md) | 1 | Desktop tabs/sidebar list SDK sessions with status dots + placeholder pane + Close; TUI `SessionController` selects non-PTY pane before `SessionBridge` and pins TUI launches/actions to `"cli"` |
| 6 | Tailscale HTTPS service, origin-bound mobile auth & principal allowlist, Settings UI | [06-tailscale-mobile-auth.md](2026-12-11-mobile-companion/06-tailscale-mobile-auth.md) | 1 | `TailscaleServeService` with ownership file + provisional probe authority + post-bind startup, origin-bound `Bearer` + `taskflow.mobile.<token>` auth + CSP, `local`/`mobile`/`sdk-agent` principal allowlists, `config.mobileDir` + typed settings fixtures, Settings QR pairing & revocation |
| 7 | Shared `@taskflow/session-ui` package | [07-session-ui-package.md](2026-12-11-mobile-companion/07-session-ui-package.md) | 1 | Reusable Zustand store (buffer-merge subscribe/resync + `SDK_SESSION_HISTORY_PAGE`) + timeline + memoized completed-block markdown + work log + tool cards + approval (`allow_once`/`allow_session`/`allow_always`/`deny`)/user-input/plan cards + composer + `THIRD_PARTY_LICENSES.md` |
| 8 | Mobile UI previews (owner gate) & Mobile Companion PWA (`packages/mobile`) + packaging | [08-mobile-companion-pwa.md](2026-12-11-mobile-companion/08-mobile-companion-pwa.md) | 2, 3, 4, 5, 6, 7 | Task 0: iPhone HTML previews over loopback (**owner gate**); Tasks 1–4: full iPhone PWA (`/mobile/` + `/mobile/THIRD_PARTY_LICENSES.txt`), origin-bound pairing, worktree-safe launch, git sheet, real packaged Electron spawn across macOS/Windows/Linux + Windows quit check, **Stage 1 owner gate** |

### Stage 2: Desktop SDK rendering and CLI/SDK dual-mode controls

| # | Section | File | Depends on | Ends with |
|---|---|---|---|---|
| 9 | Desktop full SDK session renderer (`SdkSessionPane`) | [09-desktop-sdk-renderer.md](2026-12-11-mobile-companion/09-desktop-sdk-renderer.md) | 5, 7, 8 | Desktop replaces placeholder pane with `@taskflow/session-ui` over `connection-registry.ts`, `openFileInApp` links, `ChangesPane` file selection, theme alignment |
| 10 | Default CLI/SDK mode setting & Shift+Click mode option | [10-cli-sdk-mode-setting-and-shift-click.md](2026-12-11-mobile-companion/10-cli-sdk-mode-setting-and-shift-click.md) | 9 | `general.defaultSessionMode` in Settings -> Defaults, Session Mode picker in Shift+Click dialog, optimistic tab uses response `mode`, full monorepo verify & final review |
| 10a | Read-only transcript for interrupted SDK sessions (owner-approved fix) | [10a-interrupted-session-transcript.md](2026-12-11-mobile-companion/10a-interrupted-session-transcript.md) | 9 | `MSG.SDK_SESSION_TRANSCRIPT` + history/detail fallback for non-live sessions, rendered under the Resume/Close banner on desktop and mobile |

**Order:** `1 -> 2 -> 3 -> 4 -> 5 -> 6 -> 7 -> 8 Task 0 [Mobile UI preview owner gate] -> 8 Tasks 1–4 [Stage 1 iPhone owner gate] -> 9 -> 10`.

## Global constraints (every section)

- `bun` only (never `npm` or `yarn`). No `as any`. No unused exports. No disabled `oxlint` rules. Reuse existing types and helpers before adding new ones.
- No `mock.module` in new tests. Inject dependencies instead.
- Run UI component tests one file at a time (`bun test <file>`) because `mock.module` in older tests leaks across files.
- Never run bare `bun fmt` or `bun run format`. Format only touched files with `bun fmt <files>`.
- Typecheck touched workspaces (`bun run --filter <pkg> typecheck`) and run `bun run lint` before every commit.
- Code adapted from `t3code` (MIT, `https://github.com/pingdotgg/t3code`, commit `33ee8713bd5d177395588e7016f64c027e4b4c8c`) keeps an attribution comment at the top of the file or block (`// Adapted from t3code (MIT, https://github.com/pingdotgg/t3code, 33ee8713): <path>`) AND its upstream MIT copyright/permission notice is distributed in `THIRD_PARTY_LICENSES.md` (Electron resources) and `/mobile/THIRD_PARTY_LICENSES.txt` (served PWA).
- Commits: no `Co-Authored-By` or other trailers. Never push (the owner pushes). Do not create new branches or worktrees without approval.
- Log commits and edited files with `taskflow-cli log commit` / `taskflow-cli log file` when running inside Taskflow task context, and update `task-tray` (`TSK-11`) at handoff.

## Cross-section interfaces

- **`SessionMode` (`packages/shared/src/types/agent.ts`):** `"cli" | "sdk"`; `SDK_SUPPORTED_AGENT_TYPES = ["claude", "codex", "opencode", "kimi", "antigravity"] as const`; `supportsSdkMode(value)`.
- **`SessionRef.mode` (`packages/shared/src/types/task.ts`):** optional `SessionMode` (absent = `"cli"`). `SessionCreateResponse` returns `{ sessionId: string; mode: SessionMode }` (backed by `createSessionWithMeta`; existing `createSession` keeps returning `Promise<string>`). `SessionStatusEvent` carries optional `mode?: SessionMode`.
- **`SdkTurnItem`, `SdkPendingRequest`, `SdkSessionSnapshot`, `SdkStreamEnvelope`, `SdkSessionEvent`, WS payloads (`packages/shared/src/types/sdk.ts`):** canonical types shared by backend, `@taskflow/session-ui`, `packages/mobile`, and `packages/ui`.
- **`SdkSessionDriver` & `SdkDriverHandle` (`packages/backend/src/services/sdk/types.ts`):** uniform contract implemented by Sections 2, 3, and 4 and orchestrated by Section 1's `SdkSessionManager`.
- **`JsonRpcStdioClient` (`packages/backend/src/services/sdk/jsonrpc-stdio.ts`):** built in Section 3 (configurable outgoing `"jsonrpc"` header; accepts incoming frames with or without `"jsonrpc"`), reused by Section 4 (`AcpDriver`).
- **`createServer` & `Router` additions (`packages/backend/src/ws/server.ts`, `router.ts`):** multi-listener `onDisconnect`, `sendToClient(clientId, event)` with drain-based resync, `principal: "local" | "mobile" | "sdk-agent"` on HTTP & WS dispatch, owner-scoped mobile broadcast filter, `disconnectByMobileSession(id)` and `disconnectAllMobileSessions()`.
- **`SdkTransport` (`packages/session-ui/src/types.ts`):** `{ sendRequest, subscribeEvents, onReconnect }` contract implemented by `packages/mobile` (Section 8) and `packages/ui` over `connection-registry.ts` (Section 9).
- **Tailwind v4 & oxlint:** both `packages/mobile/src/styles/global.css` (with `@theme inline`) and `packages/ui/src/styles/global.css` declare `@source "../../../session-ui/src";`. `.oxlintrc.json` browser + React rule globs include `packages/session-ui/src/**` and `packages/mobile/src/**`.

## Review focus

1. **Loopback, principal isolation & origin-bound auth.** `resolveBackendHost()` never accepts non-loopback binds. Mobile auth uses origin-bound `Bearer` + WS subprotocol `taskflow.mobile.<token>` (no cross-port cookies) with strict CSP on `/mobile/*` and exact `host:port` + `Origin` checks. Mobile allowlist rejects `initCommand`/`cwd`/`master`, blocks `/cdp/*`, `/api/browser/*`, raw-file token auth, desktop settings writes, and pairing admin, and scopes broadcasts to active task/project SDK sessions. SDK child processes receive ephemeral per-session `sdk-agent` tokens, never the master `apiToken`. Tailscale Serve requires a positive match against its ownership file (never hijacking unknown live or dead targets) and uses a provisional probe authority before promoting to active.
2. **Lock-safe teardown, shutdown & worktree safety.** Owner archive/delete/remove use two-phase `drainOwnerSessionsForRemoval` (fence under owner lock -> release lock -> await `stopSession` -> reacquire lock), avoiding `withOwnerLocks`/`sessionQueue` deadlock. Electron quit calls `POST /api/system/shutdown` for Windows-safe graceful shutdown. `DataDirMigrator` busy checks count starting/running/closing SDK sessions. Worktree init timeout stops the init shell and fails setup rather than publishing `worktree.path` early; SDK launches reject pending worktrees.
3. **No PTY bleed & mode fidelity.** Desktop Stage 1 and TUI (`SessionController` before `SessionBridge`) never invoke PTY RPCs for `mode === "sdk"`. TUI launches/actions and HTTP automation pin `"cli"`. Resume uses `ref.mode ?? "cli"` and restores saved effective `agentOptions` verbatim.
4. **Protocol fidelity & compiled binary.** Claude compiled smoke test exercises `query()` for both native and Windows `.js` shim paths (via `executable: "node" | "bun"` + `spawnClaudeCodeProcess`); `allow_session` filters strictly to session-scoped suggestions; `ExitPlanMode` is interactive. Codex tests against `codex app-server generate-json-schema --experimental` with separate command/file, permission-grant, and user-input encoders. ACP checks v1 vs v2 capability paths (`capabilities.session`, `replayFrom`, `state_update`), ends v1 replay at `session/load` response, preserves opaque permission option IDs (`allow_always` vs `allow_session`), and tests against fixtures from all 3 CLIs.
5. **Streaming correctness & bounded payloads.** Client buffers live events during subscribe/resync, advances `lastSequence` strictly on contiguous sequences (`=== lastSequence + 1`), and requests a fresh full snapshot on any sequence gap or `MSG.SDK_SESSION_RESYNC`; `MSG.SDK_SESSION_HISTORY_PAGE` loads older pages; whole-frame byte budgets cap all fields + deltas with paginated `MSG.SDK_SESSION_ITEM_DETAIL`.

## Plan review log

- **Round 1** (2026-12-11, `gpt-6.2-sol`, `reviews/round-1.md`, triage `reviews/round-1-triage.md`): 4 blockers, 10 majors, 3 minors — all confirmed and folded into spec, index, `chain.md`, and Sections 01–10.
- **Round 2** (2026-12-11, `gpt-6.2-sol`, `reviews/round-2.md`, triage `reviews/round-2-triage.md`): 4 blockers, 9 majors, 2 minors — all confirmed and folded into spec, index, and Sections 01–10.
- **Round 3** (2026-12-11, `gpt-6.2-sol`, `reviews/round-3.md`, triage `reviews/round-3-triage.md`): 2 blockers, 6 majors, 2 minors — all confirmed and folded into spec, index, and Sections 01, 03, 04, 06, 07, 08, and 10.
- **Round 4** (2026-12-11, `gpt-6.2-sol`, `reviews/round-4.md`, triage `reviews/round-4-triage.md`): 2 blockers, 5 majors, 3 minors — all confirmed and folded into spec, index, `chain.md`, and Sections 01, 04, 06, 08, and 10 (plus owner's Mobile UI preview gate and Neon chain sessions).
- **Round 5** (2026-12-11, `gpt-6.2-sol`, `reviews/round-5.md`, triage `reviews/round-5-triage.md`): 1 blocker, 3 majors, 3 minors — all confirmed and folded into spec, index, `chain.md`, and Sections 01, 06, and 08.
- **Round 6** (2026-12-11, `gpt-6.2-sol`, `reviews/round-6.md`, triage `reviews/round-6-triage.md`): 1 blocker, 3 majors, 1 minor — all confirmed and folded into spec, index, `chain.md`, and Sections 01 and 06.
- **Round 7** (2026-12-11, `gpt-6.2-sol`, `reviews/round-7.md`, triage `reviews/round-7-triage.md`): 1 blocker, 2 majors, 0 minors — all confirmed and folded into spec, index, and Sections 01 and 06.
- **Round 8** (2026-12-11, `gpt-6.2-sol`, `reviews/round-8.md`, triage `reviews/round-8-triage.md`): 1 blocker, 3 majors, 0 minors — all confirmed and folded into spec, index, and Sections 01 and 06.
- **Round 9** (2026-12-11, `gpt-6.2-sol`, `reviews/round-9.md`, triage `reviews/round-9-triage.md`): 1 blocker, 2 majors, 2 minors — all confirmed and folded into spec, index, and Sections 01, 06, and 08.
- **Round 10** (2026-12-11, `gpt-6.2-sol`, `reviews/round-10.md`, triage `reviews/round-10-triage.md`): 1 blocker, 1 major, 0 minors — all confirmed and folded into spec, index, and Sections 01 and 06.
- **Round 11** (2026-12-11, `gpt-6.2-sol`, `reviews/round-11.md`, triage `reviews/round-11-triage.md`): 0 blockers, 1 major, 1 minor — both confirmed and folded into spec, index, and Sections 01 and 06.
- **Round 12** (2026-12-11, `gpt-6.2-sol`, `reviews/round-12.md`, triage `reviews/round-12-triage.md`): 0 blockers, 1 major, 1 minor — both confirmed and folded into spec, index, and Sections 01 and 06.
- **Round 13** (2026-12-11, `gpt-6.2-sol`, `reviews/round-13.md`, triage `reviews/round-13-triage.md`): 0 blockers, 1 major, 0 minors — confirmed and folded into spec, index, and Section 01.
- **Round 14** (2026-12-11, `gpt-6.2-sol`, `reviews/round-14.md`): 0 blockers, 0 majors, 0 minors — clear, ready for implementation.
