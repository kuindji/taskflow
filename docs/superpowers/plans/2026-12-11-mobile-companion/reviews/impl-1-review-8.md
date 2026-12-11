Failed-worktree cleanup can delete an unrelated checkout, and SDK transcript truncation was reproduced in memory. Typecheck, lint, and 42 focused tests passed; filesystem-backed tests could not run in the read-only sandbox.

Full review comments:

- [P1] Verify the checkout before deleting a failed worktree — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/task-worktree-cleanup.ts:27-35
  If the failed checkout is moved and another registered worktree takes its old directory, deleting the failed task with worktree cleanup enabled force-removes the replacement checkout and can destroy its uncommitted changes. `cleanupTaskWorktree` reconstructs the old path from the branch name, but `removeWorktree` only verifies that the checkout belongs to the repository, not that it belongs to the task. Verify the checkout’s identity before removing it.

- [P2] Preserve oversized streamed deltas in SDK transcripts — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/sdk-session-manager.ts:1276-1279
  When a driver emits an `item.delta` whose encoded record exceeds 4 MiB, persistence applies the live preview cap instead of splitting the delta. I reproduced a 5 MiB output delta restoring as only 65,534 bytes, even though it fits within the transcript’s retention limit. Split oversized persisted deltas into bounded records so item detail remains intact after resume.

- [P2] Gate SDK controls on successful session publication — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/sdk-session-manager.ts:1781-1789
  During resume, the session ID is already known and the driver is registered before the owner write commits. A concurrent prompt can therefore reach the driver while `SESSION_RESUME` is still pending; if the write fails, rollback closes the driver but cannot undo work the prompt started. Gate client controls on the published generation, not just the presence of a driver handle ([publication contract](docs/superpowers/specs/2026-12-11-mobile-companion-design.md#L59-L62)).

- [P2] Keep SDK launch responses consistent after publication — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/session-lifecycle.ts:1420-1423
  When an SDK session starts in a hidden project and the unhide write fails, the create or resume call reports failure after the session is already published. The error path leaves the driver and its token live, and a create request never dispatches its initial prompt. Make the unhide write best-effort after publication, or tear down the published session before returning an error.

- [P2] Match SDK agent instructions to scoped CLI permissions — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/session-lifecycle.ts:1001-1002
  For browser work, `buildSystemPrompt` tells the SDK agent to use `taskflow-cli browser` and not launch its own browser, but the agent’s token is intentionally denied access to both the browser API and CDP. Give SDK agents instructions that say Taskflow browser integration is unavailable in this mode rather than directing them to commands that always fail ([token scope](docs/superpowers/specs/2026-12-11-mobile-companion-design.md#L145)).
