Changes required. Backend typechecking and all 139 focused tests passed, but separate fixtures reproduced a surviving Windows descendant and a successful turn mislabeled as interrupted.

Full review comments:

- [P2] Track Windows descendants after their launcher exits — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/process-stopper.ts:1020-1022
  If a Windows SDK command starts a background server and its launcher exits before Force Stop or Close, the server still points to the exited launcher, not to Claude. `collectTree` only follows parent links present in the shutdown snapshot. A mocked Windows process table reproduced `{ status: "stopped" }` with the server still alive and able to hold its port. Track Windows process membership from launch rather than relying solely on the stop-time snapshot, as required by the [full-tree teardown contract](docs/superpowers/specs/2026-12-11-mobile-companion-design.md#L147).

- [P2] Preserve successful turns when Force Stop fails — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/claude-driver.ts:3530-3535
  If Claude completes a turn while Force Stop is still discovering the process tree and discovery then fails, the successful result is recorded as `interrupted` even though no signal was sent. A fixture reproduced this with a delayed process-table timeout. Resetting `forceInterrupted` after the failure cannot undo the persisted turn status; distinguish a pending stop attempt from an actual interruption.
