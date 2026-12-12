The shutdown path can leave a Claude descendant running after the backend exits. The 115 focused tests, backend typecheck, and lint passed, but a separate in-memory reproduction confirmed the shutdown gap.

Review comment:

- [P2] Wait for follow-up SIGKILL passes during shutdown — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/claude-driver.ts:1637-1645
  If a Claude subprocess forks after the initial process snapshot and shutdown has exhausted its wait budget, `waitForPendingSignals()` can return after the first SIGKILL pass, before `process-stopper.ts` finishes the scan that discovers the new descendant. I reproduced `stopAllSessions()` returning with that descendant still running; it was killed only after the scan resumed. Keep the shutdown barrier open across descendant discovery and any follow-up signal passes so backend exit cannot cut them off.
