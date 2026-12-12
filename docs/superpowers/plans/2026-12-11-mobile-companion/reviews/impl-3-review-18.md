Changes required: both teardown paths can leave a dead Codex session registered as live. The focused suites reported 118 passing tests, and backend typechecking and targeted lint passed; both findings were reproduced separately with mocked process behavior.

Full review comments:

- [P2] Retry teardown after an unexpected Codex exit — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/jsonrpc-stdio.ts:1406-1409
  If the first process-tree stop fails transiently, `waitForConfirmedTreeTeardown()` refuses another attempt even after Codex exits. That leaves `onExit` deferred indefinitely, so Taskflow can still show a dead session as working or awaiting approval. I reproduced this with a mock stopper that failed once and would have succeeded on retry: the fallback kill exited the child, but no retry or exit notification followed.

- [P2] Verify process exit after an explicit Force Stop — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/jsonrpc-stdio.ts:592-600
  Explicit Force Stop uses the same abort flag as shutdown-budget escalation. That correctly skips SIGTERM, but `process-stopper.ts:848–857` also skips the bounded exit-verification wait after SIGKILL. If the process is still visible in the first scan, Taskflow reports failure and leaves the session registered with its RPC client closed, even if the process exits milliseconds later. I reproduced this with a process-table mock that cleared 30 ms after SIGKILL.
