Worktree recovery can delete user changes, and SDK teardown can hang or leave a live driver behind. The 215 focused tests and backend, UI, and Electron typechecks passed; the full suite reported 131 failures that were not triaged.

Full review comments:

- [P1] Do not record a branch that worktree creation failed to claim — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/worktree-setup.ts:211-214
  When two tasks with the same slug start setup concurrently, both can pass the availability check before Git accepts one and rejects the other. I reproduced both tasks recording the same branch, including the failed task. Choosing **Use Main Checkout** on that failed task then lets `cleanupTaskWorktree` derive and force-remove the successful task’s checkout. Only persist the candidate branch once this task has successfully claimed it.

- [P1] Preserve worktree changes when initialization fails — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/worktree-setup.ts:277-284
  If an init command writes files and then exits nonzero or times out, `finishWorktree` automatically calls `cleanupFailedCheckout`. That uses `removeWorktree`, which forcibly removes dirty checkouts, and then force-deletes the branch. A failed setup can therefore erase uncommitted work without confirmation. Keep the failed state and its checkout available for recovery; automatically remove it only when doing so cannot discard changes.

- [P2] Finish SDK launch without waiting for the initial turn — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/session-lifecycle.ts:1331-1335
  If the driver’s `sendPrompt` promise stays pending until the turn completes, a first turn waiting for approval keeps the already-published session registered as an in-flight launch. Owner removal and shutdown both wait for those launch promises before closing drivers, so neither can close the driver to unblock the turn. End launch tracking once the session is published and handle initial-prompt completion or failure separately.

- [P2] Apply project removal fences to session moves — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/session-lifecycle.ts:2100-2105
  If another client creates a task while project removal is waiting for a driver to close, that task is absent from the removal snapshot. A move into the new task checks only the two direct owner keys, so it succeeds despite the containing project’s fence. `removeProject` then deletes the destination task and its transcript without stopping the moved driver. Include the containing project keys in the move’s lock and fence checks.

- [P2] Leave time for SDK process cleanup before Electron kills the backend — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/sdk-session-manager.ts:1529-1532
  On Windows, if an SDK driver hangs in `close()`, Electron terminates the backend after five seconds, but the backend waits five seconds from the later start of driver teardown before it even calls `stopProcess`. The fallback therefore kills the backend before it can stop the SDK process tree or finish draining writes. Budget driver teardown and escalation within the outer quit deadline.

- [P2] Enforce the SDK frame cap on collection items — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/sdk-session-manager.ts:185-192
  For a file search with long matching lines, each budgeting pass rebuilds the matches from the original item and halves the same list, so later passes do not shrink it further. A focused driver fixture with 200 matches produced a 354,334-byte WebSocket frame despite the 256 KiB cap. Fit the collection to the remaining byte budget and verify the final serialized frame before sending it.

- [P2] Preserve transcript item order across SDK resume — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/sdk-session-manager.ts:769-776
  When a driver introduces an item with a small delta and then upserts a different item, the manager shows the delta-created item first live but persists the upsert first. I reproduced an assistant message appearing before a command in the live snapshot and after it on resume. Persist item creation in order even when subsequent text is buffered for checkpointing.
