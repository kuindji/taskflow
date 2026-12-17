Read-only fixtures reproduced duplicate task creation after a backend restart and automatic connection after a cancelled first pairing. Workspace typechecking and 383 focused tests passed.

Full review comments:

- [P2] Prevent task retries from creating duplicates after a restart — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/handlers/task.ts:63-63
  If the backend saves a task but the phone loses the reply, New Task offers a retry with the same `createId`. The dedupe entry disappears on backend restart or after 10 minutes, so that retry can create a second task and start a second worktree. I reproduced the restart case with the real task handler and mobile launch flow. Persist the request-to-task mapping or reconcile the first attempt before retrying ([lost-reply contract](docs/superpowers/plans/2026-12-16-native-mobile-app/02-backend-desktop.md#L115-L120)).

- [P2] Roll back a first pairing cancelled during save — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/lib/connection-controller.ts:543-550
  If someone opens a pairing link on an unpaired phone and presses Back while the save is pending, the controller reports cancellation but keeps the new machine and token. Restoring `lastUsedId` to `null` does not undo that: startup falls back to the first saved machine, so the app connects to the cancelled machine on relaunch. I reproduced this after both writes completed. Remove the cancelled entry and revoke its token rather than only restoring the startup preference ([startup fallback](docs/superpowers/plans/2026-12-16-native-mobile-app/04-connection.md#L144)).
