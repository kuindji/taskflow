Backend typechecking passed, but targeted fixtures reproduced teardown paths that can kill unrelated processes, leave Windows descendants running, or keep a dead session's token valid.

Full review comments:

- [P1] Stop tracking POSIX groups whose leader PID was reused — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/process-stopper.ts:426-432
  If a teardown retry finds that a captured group leader's PID has been reused, `runningCaptured()` excludes the replacement leader but still expands the old PGID through its members. In an injected process table, a retry after a failed scan signaled both an unrelated group member and its replacement leader. Invalidate the PGID when the leader's identity changes, and continue stopping only verified descendants of the original process.

- [P2] Verify Windows descendants after Claude has already exited — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/claude-driver.ts:1706-1709
  If Claude exits before the first Windows process lookup, the stopper returns `gone` without reading the process table, and the driver treats that as confirmed teardown. An injected Windows process table reproduced zero signals to a surviving child. Taskflow can then remove the session while its background command is still running. Track Windows descendants independently of the root PID so this path satisfies the [full-tree teardown contract](docs/superpowers/plans/2026-12-11-mobile-companion/02-driver-claude-sdk.md#L26-L29).

- [P2] Revoke the agent token when Claude exits — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/claude-driver.ts:3367-3371
  If Claude crashes and process-tree verification fails, the driver defers `onExit`, which is also what triggers token revocation. An injected exit and teardown failure left the token valid even though the driver rejected new prompts as closed. A surviving child can therefore keep making owner-scoped writes until someone retries cleanup. Revoke the token on process exit while retaining the session and transcript for teardown retries, as required by the [token lifetime contract](docs/superpowers/specs/2026-12-11-mobile-companion-design.md#L145).
