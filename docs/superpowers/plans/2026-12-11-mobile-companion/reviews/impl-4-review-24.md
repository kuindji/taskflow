The patch leaves stale entries after multi-file edits and can lose Kimi's approval policy or first-prompt context. Backend typechecking passed and 51 focused tests passed; the read-only sandbox blocked seven tests that need temporary directories.

Full review comments:

- [P2] Reconcile the initial edit item when a patch expands — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:373-376
  When an ACP edit starts without diff details and later reports multiple files, this branch assigns every file a new item ID and leaves the original running item in the transcript. A fake peer reproduced a completed two-file patch with both files marked completed but an extra `Apply patch` entry still marked running. Reuse or retire the initial item when the per-file details arrive so the transcript reflects the actual changes in the [file-change contract](docs/superpowers/specs/2026-12-11-mobile-companion-design.md#L86).

- [P2] Preserve Kimi's approval policy across Plan mode — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:3165-3172
  Entering Plan from Kimi Auto overwrites `currentPermissionMode` with `manual`, but `exitKimiPlanModeIfActive` uses that same field to restore the previous mode. A fake peer confirmed that approving the plan changes the session from Auto to Manual, so subsequent in-workspace edits require confirmation again. Preserve the pre-Plan policy separately from the policy used while planning.

- [P2] Match Kimi slash parsing when restoring first-prompt context — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/session-lifecycle.ts:408-415
  If a user runs only `/ help` before resuming, Kimi's dispatch parser trims after the slash and runs the local `help` command without sending Taskflow context. The resume classifier instead treats the completed command as a model prompt, so the first real prompt after resume omits the project and task instructions required by the [first-prompt fallback](docs/superpowers/plans/2026-12-11-mobile-companion/04-driver-acp.md#L31). Use the same command parser for dispatch and resume.

- [P3] Keep cumulative usage when the final usage write is missing — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/session-lifecycle.ts:338-341
  ACP persists `turn.completed` and the cumulative `session.usage` in separate writes. If the backend stops between them, resume replaces the last durable cumulative total with the final turn's usage alone. An in-memory replay with 105 prior input tokens followed by a 5-token completion restored 5 tokens and lost the prior cost. Reconcile the trailing turn against the last cumulative record instead of replacing it.
