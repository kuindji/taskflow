Changes required. All 109 focused tests passed, but a separate component check reproduced duplicate launches after reconnecting with a non-default model, and the TUI recovery flow relies on stale archive data.

Full review comments:

- [P2] Preserve the selected model when retrying after reconnect — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/components/NewSessionSheet.tsx:218-225
  If a phone selects a non-default model and loses the `SESSION_CREATE` reply, reconnecting clears `model` in the model-loading effect. The next submit builds different `agentOptions`, so it generates a new `launchId` even though the user did not change anything. A component check reproduced two launches after a single reconnect. Preserve the selection when refreshing models for the same agent and account, or have Retry resend the original payload and ID.

- [P2] Keep delayed mobile retries from starting a second session — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/handlers/session.ts:53-55
  If the backend starts a session but the phone loses the reply, the sheets still offer Retry after the backend forgets the ID at 10 minutes. A user who returns to the phone after that window can start a second session while the original is still live; the previous list-based retry could find that live session. Retain the launch-to-session association while the session is live, or stop offering a blind retry once the deduplication window has expired.

- [P2] Refresh archived subtasks for TUI worktree recovery — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/tui/src/opentui/app.ts:1457-1461
  The active task detail reads archived children from `ArchiveStore`, but that cache is populated only when the archive sidebar is opened and is not refreshed after recovery. On a fresh TUI, a disabled parent with only a failed archived child has no recovery action. Conversely, if the failed child was cached, the action can remain visible after successful cleanup and be rejected on the next attempt. Fetch archived children when evaluating recovery and refresh them after the mutation.

- [P2] Show the full task scope before switching checkouts — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/tui/src/opentui/app.ts:1479-1482
  When invoked from a subtask, the confirmation names only that subtask, but the RPC targets the parent and rewrites the worktree for the parent and all its subtasks, including archived ones. A user can therefore approve what looks like a one-task change and redirect future sessions for the entire group to the main checkout. Name the root task and state that its subtasks are affected before asking for confirmation.

- [P3] Show checkout recovery only for a worktree launch rejection — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/tui/src/opentui/app.ts:2408-2411
  The picker replaces every launch error for a recoverable task with the main-checkout hint. The backend permits shell launches on failed worktrees, so a shell spawn error is unrelated; a connection loss after the picker opens is also masked, bypassing the offline notice. Show the recovery hint only when the backend rejected an agent launch because of the failed worktree, and preserve the original error otherwise.
