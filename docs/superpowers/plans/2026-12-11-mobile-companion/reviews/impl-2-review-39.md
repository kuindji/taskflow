Changes required: Windows teardown can report success while leaving a worker alive, and graceful interrupt can recommend force-stopping a session that is already aborting the prompt. Backend and Electron typechecks and 107 focused tests passed; nine tests requiring filesystem writes or real process inspection were excluded under the sandbox.

Full review comments:

- [P2] Track Windows descendants after their launcher exits — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/process-stopper.ts:1020-1022
  If a Claude tool starts a background server on Windows and the intermediate launcher exits before Close or Force Stop, the server still points to the exited launcher. The shutdown snapshot can no longer link it to Claude. A mocked Windows process table reproduced `{ status: "stopped" }` with the server still alive and able to hold its port. Track process-tree membership from launch to meet the [full-tree teardown contract](docs/superpowers/specs/2026-12-11-mobile-companion-design.md#L147).

- [P2] Wait for the graceful deadline before recommending Force Stop — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/claude-driver.ts:3666-3671
  If the user interrupts the first prompt while Claude is still preparing the turn, `still_queued` can include the prompt even though Claude has latched the interrupt. A fixture that delivered the aborted result after one second reproduced a Force Stop recommendation at 750 ms, followed by a genuinely interrupted turn. Use the remaining [10-second graceful interrupt deadline](docs/superpowers/specs/2026-12-11-mobile-companion-design.md#L148) to confirm the outcome before advising the user to terminate the session.
