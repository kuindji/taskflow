# Deferred P2s review triage (Sol `gpt-6.2-sol`, base `ebba8b46`, 2026-12-16)

Review: `deferred-review.md` (commits `44d5cb24` idempotent mobile launches, `2d42ad65` TUI failed-worktree recovery). 4 P2 + 1 P3, all confirmed and fixed test-first. Loop stopped after one round: only P2/P3 edge cases.

| # | Sev | Finding | Verdict | Action |
|---|---|---|---|---|
| 1 | P2 | A reconnect reloads the model list and clears the chosen model, so the retry is a different request, gets a new launchId and starts a second session. | Confirmed (test reproduced it). | `NewSessionSheet` resets the model only when the agent/account changes, and drops it only if the reloaded list no longer has it. Test: `NewTaskWorktree.test.tsx` "keeps the chosen model across a reconnect so the retry reuses the launchId". |
| 2 | P2 | The backend forgets a launchId after 10 min even while its session is still running; a late retry starts a second one. | Confirmed by reading. | `createLaunchDedupe` takes `keep(value)`; `SESSION_CREATE` keeps entries whose session is live (`sdkSessionManager.has` / `ptyManager.has`), past the TTL and outside the size cap. Test: `launch-dedupe.test.ts` "keeps a launch past the TTL while its result is still live". |
| 3 | P2 | TUI recovery read archived subtasks from the on-demand `ArchiveStore` cache, which can be empty or stale. | Confirmed by reading. | TUI evaluates recovery over live active tasks only (archived subtasks cannot start sessions; a restored one is active again). |
| 4 | P2 | Confirming from a subtask named only the subtask, but the RPC switches the root and all its subtasks. | Confirmed. | The confirmation names the root task and says "and its subtasks" when it has any. Test: `app.test.ts` "names the parent and its subtasks when recovering from a subtask". |
| 5 | P3 | The picker replaced every launch error on a recoverable task with the recovery hint (shell errors, connection loss). | Confirmed (test reproduced it). | The hint shows only for an agent launch rejected with the task's own setup error; anything else keeps its message. Test: `app.test.ts` "keeps the original error when the failed-worktree task's launch failed for another reason". |
