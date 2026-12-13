Changes required: workspace auto-approval can proceed without checking every patch target, and an interrupted usage write can inflate resumed totals. Backend typechecking passed; 70 ACP tests passed, and three filesystem-dependent ACP tests were blocked by the read-only sandbox.

Full review comments:

- [P1] Verify every patch target before workspace auto-approval — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/workspace-guard.ts:270-279
  When an OpenCode ACP v1 patch reports one path in `locations` and additional targets in `rawInput.patchText`, the workspace guard checks only the listed path. An in-memory normalization check confirmed that a move reported as `edit` loses its destination, so the driver can grant `allow_once` without verifying that every affected file is inside the workspace. Include patch targets in the check, or require confirmation when the complete target set cannot be determined, as required by the [ACP plan](docs/superpowers/plans/2026-12-11-mobile-companion/04-driver-acp.md#L44-L46).

- [P2] Avoid double-counting streamed usage on resume — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/session-lifecycle.ts:358-370
  If the backend stops after persisting `turn.completed` but before the final `session.usage` write, Antigravity's last live usage snapshot already includes the active turn. Recovery then adds that turn again. An in-memory replay restored 220 input tokens instead of 160, and compaction preserved the same overcount. Distinguish live estimates from completed-turn checkpoints in both recovery paths.
