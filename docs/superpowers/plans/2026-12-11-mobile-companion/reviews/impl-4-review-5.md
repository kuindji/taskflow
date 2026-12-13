Workspace auto-approval can grant shell requests without verifying their targets, and Antigravity’s v1 resume path omits the current Taskflow instructions. All 33 focused tests and backend type-checking passed; no live provider sessions were run.

Full review comments:

- [P1] Require confirmation for shell requests with unknown targets — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:1315-1323
  OpenCode 2.0.29 reports a shell command’s working directory in `toolCall.locations`, not the files the command will touch. With workspace auto-approval enabled, this branch treats that directory as a verified target and grants `allow_once`, even though the command can affect files outside it. Keep shell requests interactive when their actual targets are unknown, as required by the [workspace approval rule](docs/superpowers/plans/2026-12-11-mobile-companion/04-driver-acp.md#L44-L46).

- [P2] Pass Taskflow instructions when loading Antigravity sessions — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:1564-1570
  Antigravity 1.5.30 advertises v1 `loadSession` and native system-prompt append. The driver marks the instructions as injected before choosing the resume method, but the `session/load` branch never sends the metadata. A fake peer using the captured capabilities confirmed that resuming a session with no prior turns sends neither the native append nor the first-prompt `<taskflow-context>` fallback. Mark injection only when the chosen RPC sends the instructions; otherwise use the [first-prompt fallback](docs/superpowers/plans/2026-12-11-mobile-companion/04-driver-acp.md#L31).
