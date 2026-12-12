A Windows teardown retry can target an unrelated process, and the new lifecycle test is timing-dependent. Backend typechecking and lint passed.

Full review comments:

- [P1] Remember reused Windows PIDs across teardown retries — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/process-stopper.ts:392-400
  After a failed Windows teardown, `runningCaptured()` excludes a replacement process when it detects PID reuse, but leaves the original entry in `capturedTrees`. If the replacement exits before the next retry, the stopper treats that PID as an exited member of the original tree and can signal the replacement’s surviving children. A mocked process-table replay reproduced an unrelated child being selected for termination. Keep known-reused PIDs excluded on subsequent polls and retries.

- [P2] Wait for the fake SDK driver before testing teardown — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/handlers/__tests__/session-sdk.test.ts:2565-2568
  The 15 ms sleep does not guarantee that `resumeSession()` has reached the fake driver and installed its abort listener. If setup takes longer, `closeClientSession()` can cancel before the driver starts, so there is no teardown error to surface. The assertion failed in a combined test run and passed on reruns. Have the fake driver signal that its abort listener is installed before calling close.
