Changes required: Claude teardown can report success before descendants stop, and a launcher unit test passes a fabricated PID to the real process stopper. The backend typecheck passed; 20 focused tests passed and the launcher test failed when the sandbox blocked its process lookup.

Full review comments:

- [P1] Stub process teardown in the launcher unit test — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/__tests__/claude-driver.test.ts:855-860
  Both launcher fixtures return a child with a fabricated PID but leave the real process stopper installed. If that PID belongs to an unrelated process owned by the test runner, `close()` can terminate it and its descendants. The focused test reached the OS process lookup and failed with `EPERM` in the sandbox. Inject the fake stopper described in the [driver plan](docs/superpowers/plans/2026-12-11-mobile-companion/02-driver-claude-sdk.md#L20-L21) into both fixtures.

- [P1] Await the active tree stop even after Claude exits — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/claude-driver.ts:1132-1136
  If a close or owner removal overlaps a forced interrupt after the Claude parent exits, `childExited` returns success before `inFlightTreeStop` is checked. A driver/manager fixture reproduced `stopSession()` resolving while the original stopper was still waiting on descendants. Check the in-flight stop first so owner cleanup cannot proceed before the [full tree is stopped](docs/superpowers/specs/2026-12-11-mobile-companion-design.md#L66-L68).

- [P1] Require tree-stop confirmation after a close timeout — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/sdk-session-manager.ts:2104-2107
  If `handle.close()` is still checking descendants when its deadline expires, the fallback can return `gone` because the Claude parent has already exited. The timeout leaves `closeFailureError` null, so `stopSession()` reports success and permits worktree removal without confirming those descendants are gone. A timeout fixture reproduced this ordering. Make the fallback await the active tree stop or report unconfirmed termination, as required by the [owner-removal contract](docs/superpowers/specs/2026-12-11-mobile-companion-design.md#L64-L67).

- [P2] Report the result of the original forced interrupt — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/sdk-session-manager.ts:1933-1938
  When Claude exits promptly but its descendants take more than 250 ms to stop, the manager times out the driver and starts another lookup. That lookup sees the parent as `gone`, and the new branch returns a timeout error even if the driver's original stop succeeds. A fixture with a 350 ms stop reproduced the false failure. Use the result of the operation that captured the process tree.

- [P2] Keep background commands running until they settle — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/claude-driver.ts:1967-1973
  When Claude backgrounds a Bash command, the initial tool result only acknowledges the launch and includes a `backgroundTaskId`. The driver records it as completed with exit code `0` and ignores the later `task_notification`, leaving failed commands displayed as successful. Correlate the notification with the command item before publishing its final status under the [tool-result contract](docs/superpowers/plans/2026-12-11-mobile-companion/02-driver-claude-sdk.md#L39).

- [P2] Scope graceful interrupts to the turn they target — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/claude-driver.ts:2318-2320
  If a stop request reaches Claude just after the active turn completes, the idle interrupt can acknowledge without producing another result. That leaves `interruptRequested` set, so an unrelated API error on the next prompt is recorded as an interruption and its error message is dropped. Scope the flag to the active turn and prefer Claude's explicit abort reason when available.

- [P3] Preserve Windows paths in Grep content results — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/claude-driver.ts:423-428
  When a content-mode Grep result contains a drive-qualified path such as `C:\repo\file.ts:42:match`, the parser stops at the drive colon and stores the entire row as a file path. The resulting match has neither a usable path nor a line number. Parse the line-number delimiter without excluding drive colons from the path.
