The backend typecheck and all 117 focused tests passed. Targeted simulations still reproduced a false teardown success, a quit deadline that can cut off descendant signaling, and prompt delivery during Force Stop.

Full review comments:

- [P2] Keep tracking Claude descendants after POSIX reparenting — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/process-stopper.ts:585-587
  If a Claude tool shell launches a subprocess after the initial process snapshot and exits on SIGTERM before the first verification poll, macOS and Linux reparent that subprocess. The poll can no longer find it by walking the captured PIDs, so this branch reports `stopped` even though the subprocess is still running. An injected process-table test reproduced that outcome. Use a containment mechanism that can still identify session descendants after reparenting, as required by the [Claude teardown contract](docs/superpowers/plans/2026-12-11-mobile-companion/02-driver-claude-sdk.md#L26-L29).

- [P2] Coordinate Electron's quit deadline with SDK termination — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/electron/src/backend-shutdown.ts:24-25
  On Windows, stopping Claude descendants uses one `taskkill` invocation per PID. The backend may still be waiting for that sequence after its 8.5-second shutdown budget, but Electron unconditionally kills the backend at 10 seconds, cutting off signals to the remaining descendants. This can leave a test runner or dev server alive after quitting Taskflow. Coordinate the outer deadline with the signaling phase rather than relying on the extra 1.5 seconds to satisfy the [Claude teardown contract](docs/superpowers/plans/2026-12-11-mobile-companion/02-driver-claude-sdk.md#L26-L29).

- [P2] Reject new prompts while Force Stop is in progress — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/claude-driver.ts:3472-3475
  If one client sends a prompt while another client is force-stopping the same idle session, `sendPrompt()` still sees `closed === false` and immediately hands the prompt to Claude. A fake SDK reproduced delivery before the stop finished, so Claude can start new work during teardown or acknowledge a prompt that is then lost. Fence prompt submission as soon as Force Stop begins and lift the fence if teardown fails.
