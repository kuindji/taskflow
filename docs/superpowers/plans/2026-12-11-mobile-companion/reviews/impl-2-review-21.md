The shutdown path can return before signaling live Claude processes when earlier cleanup uses most of the budget. The backend typecheck and 112 focused tests passed; a separate timing test reproduced the shutdown gap.

Review comment:

- [P2] Finish signaling SDK processes before backend exit — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/sdk-session-manager.ts:2433-2436
  If settling launches or persisting interrupted sessions consumes most of the shutdown deadline, `prepareForShutdown()` can leave just 100 ms for SDK teardown. If process discovery is still running when that budget expires, `waitForPendingSignals()` finds no signal in progress and shutdown can exit before sending even the first termination signal. I reproduced this with the Claude driver and a delayed process lookup: `stopAllSessions(100)` returned with zero signals sent. Reserve time for discovery and signaling, and apply the remaining deadline to exit verification so Claude and its children are not left running after a restart.
