# Handoff: Mobile companion and SDK sessions (TSK-11)

Keep this file short. It is the only state carried between sessions. Update the status row, record concrete facts the next section needs, and update **Next step**. No narrative.

Plan index: `../2026-12-11-mobile-companion.md`. Spec: `docs/superpowers/specs/2026-12-11-mobile-companion-design.md`. TaskTray: `TSK-11`. Chain protocol: `chain.md`.

## Next step

**Implement Section 2** (`02-driver-claude-sdk.md`): Claude Agent SDK driver (`ClaudeSdkDriver`), message/tool/approval/question/plan mapping, session resume, live config updates, and driver registration in `SdkSessionManager`.

## Status

| # | Step | Status | Commits |
|---|---|---|---|
| – | Plan & spec authoring | done | eb6844a9 |
| – | Plan reviews (`gpt-6.2-sol`) | done (14 rounds: R1 4B/10M/3m -> R14 0B/0M/0m, all folded) | eb6844a9, c4058d4b |
| 1 | SDK session core, scoped agent tokens, flat persistence & lock-safe teardown | done | 42c3cd18 |
| 2 | Claude Agent SDK driver | pending | |
| 3 | Shared stdio JSON-RPC & Codex app-server driver | pending | |
| 4 | ACP v1/v2 driver (OpenCode, Kimi, Antigravity) | pending | |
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

## Facts for the next step

- Local machine CLIs verified on 2026-12-11: `tailscale 1.106.4`, `claude 2.1.345`, `codex-cli 0.177.1` (`codex app-server`), `opencode v2.0.29` (`opencode acp`), `kimi 0.29.2` (`kimi acp`), `agy 1.5.29` (`agy acp`), `pi 0.74.2` (CLI-only in Stage 1).
- Reference `t3code` commit pinned for MIT attributions: `33ee8713bd5d177395588e7016f64c027e4b4c8c`.
- SDK driver contracts (`SdkSessionDriver`, `SdkDriverStartContext` including `signal?: AbortSignal`, `SdkDriverCallbacks`, `SdkDriverHandle`) live in `packages/backend/src/services/sdk/types.ts`. Register drivers on `sdkSessionManager` in `packages/backend/src/index.ts`.
- `SdkSessionManager` gates client reads/controls via `requirePublish: true` + `markPublished()`, enforces serialized whole-frame byte budgets across items/requests/snapshots, restricts truncated approvals to `["deny"]`, and passes a generation-scoped `sdk-agent` token in `TASKFLOW_API_TOKEN` (browser/CDP denied; `buildSystemPrompt` uses `{ sdkMode: true }`).
- Worktree `pen-icons` quirk: `packages/ui/package.json` references `file:../../../@kuindji/pen-icons/dist-pack/pen-icons.tgz`, which fails `bun install` inside `.worktrees/<name>/`. If installing `@anthropic-ai/claude-agent-sdk` or other packages touches `node_modules/.bun/`, preserve or restore `/Users/kuindji/Projects/taskflow/node_modules/.bun/pen-icons@..+..+..+@kuindji+pen-icons+dist-pack+pen-icons.tgz+6851c3e2d969e57e`.

## Deviations from the spec

- None yet.
