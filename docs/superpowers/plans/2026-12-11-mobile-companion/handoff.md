# Handoff: Mobile companion and SDK sessions (TSK-11)

Keep this file short. It is the only state carried between sessions. Update the status row, record concrete facts the next section needs, and update **Next step**. No narrative.

Plan index: `../2026-12-11-mobile-companion.md`. Spec: `docs/superpowers/specs/2026-12-11-mobile-companion-design.md`. TaskTray: `TSK-11`. Chain protocol: `chain.md`.

## Next step

**Implement Section 7** (`07-session-ui-package.md`): Shared `@taskflow/session-ui` workspace package (React 19, Tailwind v4, Zustand, Radix UI, `react-markdown`) with buffer-merge subscribe/resync, `MSG.SDK_SESSION_HISTORY_PAGE` loading, memoized completed-block streaming markdown, work log, typed tool call cards with `MSG.SDK_SESSION_ITEM_DETAIL` pagination, approval/user-input/plan cards, prompt composer, and `.oxlintrc.json` wiring.

## Status

| # | Step | Status | Commits |
|---|---|---|---|
| – | Plan & spec authoring | done | eb6844a9 |
| – | Plan reviews (`gpt-6.2-sol`) | done (14 rounds: R1 4B/10M/3m -> R14 0B/0M/0m, all folded) | eb6844a9, c4058d4b |
| 1 | SDK session core, scoped agent tokens, flat persistence & lock-safe teardown | done | 42c3cd18 |
| 2 | Claude Agent SDK driver | done | 08b27816 |
| 3 | Shared stdio JSON-RPC & Codex app-server driver | done | c88d83c6 |
| 4 | ACP v1/v2 driver (OpenCode, Kimi, Antigravity) | done | 552dd177 |
| 5 | Minimal Desktop UI & TUI SDK listing | done | 6157218b |
| 6 | Tailscale HTTPS, origin-bound mobile auth, principal allowlists & Settings UI | done | c341a1ca |
| 7 | Shared `@taskflow/session-ui` package | pending | |
| 8 | Mobile Companion PWA (`packages/mobile`) & packaging (Stage 1 owner gate) | pending | |
| 9 | Desktop full SDK renderer (`SdkSessionPane`) | pending | |
| 10 | Default CLI/SDK mode setting & Shift+Click option + final verify | pending | |

## Owner decisions

- 2026-12-11 (TSK-11): Support AgentSDK, ACP, and Codex app-server. Stage 1 keeps desktop UI minimal (listed with ability to close); mobile companion starts and communicates with SDK sessions. Stage 2 extracts/adapts t3code session rendering for desktop, keeps both CLI and SDK modes, adds a default mode setting and a Shift+Click dialog option.
- 2026-12-11 (owner chat): Tailscale is enough for remote access (no hosted relay or Cloudflare tunnels).
- 2026-12-11 (owner chat): Keep running Codex plan review rounds until zero critical/blocking/major findings remain.
- 2026-12-11 (owner chat): Show interactive mobile UI previews for owner approval before building `packages/mobile` (Section 8 Task 0 gate).
- 2026-12-11 (owner chat): Chained implementation sessions must launch Antigravity on Neon (`gemini-4-neon-high`), not Claude.
- 2026-12-11 (owner chat): Plan approved; start chaining implementation from Section 1.
- 2026-12-12 (owner chat): Owner reiterated wanting to see mobile app previews to provide corrections before/during mobile UI work (covered by Section 8 Task 0 preview gate).
- 2026-12-12 (owner chat): Use as much `t3code` (`33ee8713bd5d177395588e7016f64c027e4b4c8c`) code as possible (ACP, Tailscale, `@taskflow/session-ui`, mobile/desktop session UI) because it is well-tested and heavily used in production; preserve MIT attribution comments and `THIRD_PARTY_LICENSES.md` / `/mobile/THIRD_PARTY_LICENSES.txt`.
- 2026-12-13 (owner chat): Do not go down Codex review rabbit holes (Section 4 hit 95 rounds); 2 rounds can be too little for larger sections, but approaching round 8–10 should raise an eyebrow and trigger stopping unless a confirmed P0/P1 blocker remains.
- 2026-12-13 (owner chat, 08:04 local): Until 2026-12-13 09:05 local time, run implementation diff reviews in fresh Neon subagent sessions instead of Codex.

## Facts for the next step

- Local machine CLIs verified on 2026-12-11: `tailscale 1.106.4`, `claude 2.1.345`, `codex-cli 0.177.1` (`codex app-server`), `opencode v2.0.29` (`opencode acp`), `kimi 0.29.2` (`kimi acp`), `agy 1.5.29` (`agy acp`), `pi 0.74.2` (CLI-only in Stage 1).
- Reference `t3code` commit pinned for MIT attributions: `33ee8713bd5d177395588e7016f64c027e4b4c8c`.
- SDK driver contracts (`SdkSessionDriver`, `SdkDriverStartContext` including `signal?: AbortSignal`, `SdkDriverCallbacks`, `SdkDriverHandle`) live in `packages/backend/src/services/sdk/types.ts`. Register drivers on `sdkSessionManager` in `packages/backend/src/index.ts`.
- `SdkSessionManager` gates client reads/controls via `requirePublish: true` + `markPublished()`, enforces serialized whole-frame byte budgets across items/requests/snapshots, restricts truncated approvals to `["deny"]`, and passes a generation-scoped `sdk-agent` token in `TASKFLOW_API_TOKEN` (browser/CDP denied; `buildSystemPrompt` uses `{ sdkMode: true }`).
- Worktree `pen-icons` quirk: `packages/ui/package.json` references `file:../../../@kuindji/pen-icons/dist-pack/pen-icons.tgz`, which fails `bun install` inside `.worktrees/<name>/`. If installing `@anthropic-ai/claude-agent-sdk` or other packages touches `node_modules/.bun/`, preserve or restore `/Users/kuindji/Projects/taskflow/node_modules/.bun/pen-icons@..+..+..+@kuindji+pen-icons+dist-pack+pen-icons.tgz+6851c3e2d969e57e`.
- Section 2 (`08b27816`): pinned `@anthropic-ai/claude-agent-sdk@0.3.341`; added `claude-executable.ts` + `claude-driver.ts` and registered `ClaudeSdkDriver` in `packages/backend/src/index.ts`; added root `THIRD_PARTY_LICENSES.md` (t3code MIT notice) and bundled it in `electron/package.json` `build.extraResources` (`/mobile/THIRD_PARTY_LICENSES.txt` remains for Section 8).
- Process-tree and shutdown contracts available for Sections 3-4: `SdkSessionDriver.managesProcessTree` / `hasPendingSignals?()`, `SdkDriverHandle.managesProcessTree` / `waitForPendingSignals?()`, `SdkDriverCallbacks.onProcessExit?()` (revokes `sdk-agent` token immediately on crash before deferred `onExit`), `StopCallOptions` (`onTreeCaptured`, `onSignalStart`, `onSignaled`, `escalateSignal`, `isolatedProcessGroup`, `scanOrphansOnExit`) in `packages/backend/src/services/process-stopper.ts`, and `POST /api/system/shutdown` `{ signaling }` extension in `electron/src/backend-shutdown.ts`.
- Section 3 (`c88d83c6`): added reusable `JsonRpcStdioClient` (`packages/backend/src/services/sdk/jsonrpc-stdio.ts`, supports `includeJsonRpcHeader: boolean`, `captureDescendants`, `hasPendingSignals`, `waitForPendingSignals`, `close({ force })`, `onProcessExit`, `onExit`) and `CodexAppServerDriver` (`packages/backend/src/services/sdk/codex-driver.ts`, registered in `packages/backend/src/index.ts`) validated against `codex-schemas.json` (`codex-cli 0.177.1`). Section 4 reuses `JsonRpcStdioClient` with `includeJsonRpcHeader: true`.
- Section 4 (`552dd177`): added capability-driven ACP v1/v2 driver (`acp-driver.ts`, `acp-protocol.ts`, `acp-elicitation.ts`, `workspace-guard.ts`, fixtures `acp-agents.json`, registered for `opencode`, `kimi`, `antigravity` in `packages/backend/src/index.ts`), `writeAgentInstructionFile` (`internal-agent-skill.ts`), OpenCode `permission.hook("evaluate")` approval plugin, ACP-gated transcript resume scans (`session-lifecycle.ts`), lossless byte-0 `file_search` delta streaming with 4 KiB checkpointing, `SdkSessionManager` `file_search` `getItemDetail` paging + `replaceFileSearchOutput` >4 MiB splitting + bounded preview reconstruction/ACP settlement on restart, and `TaskStore.compactSdkLogBuffer` pinned checkpoints + grouped-grep header recovery. All 5 SDK drivers (`claude`, `codex`, `opencode`, `kimi`, `antigravity`) are now registered.
- Section 5 (`6157218b`): desktop `Tab.sessionMode`, `session-sync.ts` structural sharing, `useSessionStore.pendingRequestsBySession` (per-backend reset + `MSG.SDK_PENDING_REQUESTS_CHANGED` / `MSG.SDK_PENDING_REQUESTS_LIST` on connect/reconnect + additive `statuses?: Record<string, SessionStatus>` from principal-scoped `SdkSessionManager.getGlobalSessionStatuses`), optimistic `createSession` using `SessionCreateResponse.mode`, SDK `MSG.SESSION_STATUS` bypassing the 3s PTY debounce & focus-clear, backend `MSG.SESSION_EXITED` on explicit SDK close/stop, `SdkSessionPlaceholderPane` + `TabContent`/`TabItem`/`SessionBadge`/`close-tab` non-PTY path; TUI `SessionController` non-PTY SDK path (`bridge: null`, zero `SessionBridge` constructions or PTY RPCs, `[sdk]` tab tag, non-PTY status pane, `q` close) and explicit `mode: "cli"` pinning across `create-model.ts`, `controller.ts`, `action-runner.ts`, and `app.ts`.
- Section 6 (`c341a1ca`): `AppSettings.mobileAccess` (`enabled`, `tailscalePort`, default `443`) + `packages/shared/src/types/mobile.ts` + `MSG.MOBILE_*` + `config.mobileDir` / `tailscaleOwnershipFile` / `mobileSessionsFile` + updated UI/TUI `AppSettings` fixtures; `TailscaleServeService` (adapted from `t3code`, explicit `tailscale-serve-<instanceId>.json` ownership file, `backendHttpOrigin(localPort)` IPv4/IPv6 target, provisional probe authority, serialized queue + `mutationEpoch` immediate disable/shutdown, 30s health/repair timer, post-bind startup reconcile, bounded parallel shutdown); `MobileAuthService` (atomic single-use 5-min pairing codes, 10/min rate limit, `0o600` hashed 90-day `id.secret` tokens, immediate `sdk-agent` token + WS revocation); `ws/auth.ts` exact `host:port` + origin-bound Bearer/`taskflow.mobile.<token>` checks; `ws/mobile-policy.ts` HTTP/WS allowlists + owner-scoped mobile broadcast filter + `ws/mobile-static.ts` `/mobile/*` CSP static server; HTTP routes `/api/mobile/pair/exchange`, `/api/mobile/auth/status`, `/api/mobile/auth/logout` and local WS `MSG.MOBILE_*` handlers; Desktop Settings `MobileAccessSection` (local primary only) + `packages/ui/src/lib/qr-svg.ts` (adapted from `t3code` / Project Nayuki, MIT notices added to `THIRD_PARTY_LICENSES.md`). Fixed `isSessionMobileEligible` live-CLI gap and unpublished broadcast/pending-count visibility.

## Deviations from the spec

- Windows process-tree teardown relies on `process-stopper.ts`'s `Win32_Process` snapshot (plus root-exit orphan and reused-PID retry tracking). Tracking Windows grandchildren whose intermediate launcher exited before stop time requires native Win32 Job Objects and is deferred as a platform follow-up (POSIX uses `detached: true` + isolated `pgid`).
