A Windows teardown retry can falsely report success while a descendant is still running. All 136 focused tests, backend and Electron typechecks, and lint passed; the failure was reproduced separately with an injected Windows process table, not on a Windows host.

Review comment:

- [P2] Track late Windows descendants during teardown retries — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/process-stopper.ts:433-437
  If `taskkill` stops Claude but times out on one of its children, a retry can report `stopped` while leaving that child's subprocess running. An injected Windows process-table test reproduced this: the child spawned a subprocess between the retry's snapshot and its termination, and the post-kill scan skipped the child's PID because it had exited. Windows retains that parent PID on the surviving subprocess. Use the captured parent's creation time to follow that link while still excluding reused PIDs, as required by the [full-tree teardown contract](docs/superpowers/plans/2026-12-11-mobile-companion/02-driver-claude-sdk.md#L26-L29).
