Changes required: process teardown can signal unrelated processes or leave workers running, and Interrupt can report success while Claude retains the prompt. The backend typecheck and 106 focused tests passed; Windows behavior was reviewed from code, not verified on Windows.

Full review comments:

- [P1] Verify POSIX process identities before expanding the stop tree — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/process-stopper.ts:319-326
  On the first stop attempt, `runningCaptured` ignores a changed `startedSec`. If POSIX reuses a captured descendant's PID before the next poll, the stopper treats the replacement as part of the session and adds its children to the kill list. An in-memory fixture reproduced SIGKILL being sent to both the replacement process and its child. Compare the captured start time on every poll before signaling a PID or traversing its children.

- [P2] Check whether Claude kept the prompt queued after Interrupt — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/claude-driver.ts:3165-3172
  If Claude has received the user's prompt but queued it behind background work, `interrupt()` can return the prompt UUID in `still_queued`, meaning it will still run. The driver discards that receipt and reports success, so the prompt the user tried to stop can execute afterward. Check the receipt against the active prompt and cancel it or report that it remains queued so the [composer can offer Force Stop](docs/superpowers/plans/2026-12-11-mobile-companion/07-session-ui-package.md#L75).

- [P2] Finish signaling SDK descendants before restarting the backend — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/sdk-session-manager.ts:2399-2401
  On Windows, the stopper awaits one `taskkill` per PID. If a Claude session has a large worker tree and the shutdown budget expires during that loop, `stopAllSessions()` returns with some descendants not yet signaled. The backend restart path then calls `process.exit()`, cutting off the loop and leaving those workers running. Keep the [full-tree teardown guarantee](docs/superpowers/specs/2026-12-11-mobile-companion-design.md#L147) by separating the deadline for exit verification from the step that sends termination signals to the captured tree.
