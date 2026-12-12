The teardown changes can signal unrelated processes or report success while Claude descendants are still running. Backend typechecking passed, and injected process-table checks reproduced both failure modes; the sandbox blocked real-process verification.

Full review comments:

- [P1] Do not signal a replacement POSIX process group — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/process-stopper.ts:750-756
  When the original Claude PID has been reused by a new process-group leader, `started > registeredSec` detects the reuse but still enters the orphan-group scan. That scan accepts members of the replacement group because their start times are newer than the old registration. An injected process table reproduced signals to the unrelated group and a `stopped` result. Reject the replacement group and only stop descendants whose identities were previously captured.

- [P2] Verify descendant teardown after Claude exits — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/claude-driver.ts:1721-1723
  If Claude crashes or exits before a stop starts, the driver treats `childExited` as proof that the whole tree stopped. The natural-exit path also treats the absence of a prior stop error as confirmation, so the manager removes the session without checking for surviving commands. A fake child exit reproduced zero calls to the stopper, even after `close()`. Verify the isolated group before reporting exit or close success, as required by the [Claude teardown contract](docs/superpowers/plans/2026-12-11-mobile-companion/02-driver-claude-sdk.md#L29).

- [P2] Check the isolated group when the leader exits during discovery — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/process-stopper.ts:811-818
  If the initial start-time lookup succeeds but Claude exits before the first process-table snapshot, `rootRow` is absent and teardown never tracks the isolated PGID. A reparented command is then invisible to the PID-tree walk. An injected process table reproduced a `stopped` result with that command still alive. Use the verified orphan-group lookup in this path too, while guarding against group reuse.

- [P2] Report startup teardown signaling to Electron — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/session-lifecycle.ts:323-328
  If Taskflow quits while Claude is still starting, `prepareForShutdown()` cancels the launch and waits for `start()` to finish teardown. While that teardown is actively signaling, the driver has neither a live manager entry nor a failed-startup entry, so the shutdown probe reports `signaling: false`. On Windows, a per-PID `taskkill` pass that takes longer than Electron's 10-second deadline can therefore be cut short, leaving descendants running. Include in-flight startup teardown in the shutdown status.
