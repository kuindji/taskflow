# Handoff: Mobile companion and SDK sessions (TSK-11)

Keep this file short. It is the only state carried between sessions. Update the status row, record concrete facts the next section needs, and update **Next step**. No narrative.

Plan index: `../2026-12-11-mobile-companion.md`. Spec: `docs/superpowers/specs/2026-12-11-mobile-companion-design.md`. TaskTray: `TSK-11`. Chain protocol: `chain.md`.

## Next step

**Implement Section 5** (`05-desktop-tui-minimal-sdk.md`): Minimal Desktop UI & TUI SDK listing (list SDK sessions in task/master UI, show non-interactive placeholder/status with ability to close, and keep desktop/TUI behavior consistent with SDK session lifecycle).

## Status

| # | Step | Status | Commits |
|---|---|---|---|
| – | Plan & spec authoring | done | eb6844a9 |
| – | Plan reviews (`gpt-6.2-sol`) | done (14 rounds: R1 4B/10M/3m -> R14 0B/0M/0m, all folded) | eb6844a9, c4058d4b |
| 1 | SDK session core, scoped agent tokens, flat persistence & lock-safe teardown | done | 42c3cd18 |
| 2 | Claude Agent SDK driver | done | 08b27816 |
| 3 | Shared stdio JSON-RPC & Codex app-server driver | done | c88d83c6 |
| 4 | ACP v1/v2 driver (OpenCode, Kimi, Antigravity) | done | 552dd177 |
| 5 | Minimal Desktop UI & TUI SDK listing | pending | |
| 6 | Tailscale HTTPS, origin-bound mobile auth, principal allowlists & Settings UI | pending | |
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

## Deviations from the spec

- Windows process-tree teardown relies on `process-stopper.ts`'s `Win32_Process` snapshot (plus root-exit orphan and reused-PID retry tracking). Tracking Windows grandchildren whose intermediate launcher exited before stop time requires native Win32 Job Objects and is deferred as a platform follow-up (POSIX uses `detached: true` + isolated `pgid`).
