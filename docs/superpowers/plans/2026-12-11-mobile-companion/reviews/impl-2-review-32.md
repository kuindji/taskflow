Changes required: teardown can leave Windows descendants running or accept a prompt while Claude is still being stopped. The 129 focused tests and backend typecheck passed; targeted fixtures exposed the reported failures.

Full review comments:

- [P2] Stop Windows descendants when the parent exits during discovery — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/process-stopper.ts:831-831
  On Windows, if the parent exits after `startTime()` verifies it but before the process-table snapshot, its surviving children still report its PID as their parent. The `rootRow` check skips those children and returns `stopped` without signaling anything. A simulated Windows snapshot reproduced this; `dev-server-service.ts` then removes the registration even though the server can still be running. Walk the verified parent's descendants even when its row is missing, using creation times to exclude stale parent links.

- [P2] Keep prompt submission blocked while a timed-out force stop runs — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/claude-driver.ts:3520-3524
  If Force Stop times out while the underlying stop is still running, this branch clears `forceStopping` even though the operation can still kill Claude. In a delayed-stop fixture, `sendPrompt()` accepted a follow-up after the timeout, then the original stop terminated the process before Claude replied. Keep the mutation fence in place until the outstanding stop settles, and reopen the session only if teardown has actually failed.

- [P3] Preserve the full match count for truncated Grep results — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/claude-driver.ts:595-599
  When a content-mode Grep query hits `head_limit`, the SDK can return `totalLines` alongside `numLines` for the displayed excerpt. This branch ignores `totalLines`; a fixture with 25 matching lines and two returned rows produced `totalMatches: 2`, making the excerpt look complete. Prefer `totalLines` over `numLines` when reporting the total.
