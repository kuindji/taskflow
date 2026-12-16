Backend restarts can force connected phones to re-pair, and ordinary retry, Git refresh, and worktree failure paths can produce incorrect behavior. Typechecking passed, and focused in-memory checks confirmed token clearing, duplicate create requests, and the Git preflight bypass; the standard test suite could not start because its preload requires a writable temp directory.

Full review comments:

- [P1] Preserve mobile pairing across backend restarts — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/index.ts:267-269
  When Taskflow restarts with a paired phone connected, `TailscaleServeService.shutdown()` invokes `onDeactivated`, which closes the phone’s socket with `4401`. `MobileClient` treats that code as revocation and erases the still-valid token, so the user has to pair again from the desktop before they can resume a session from the phone. Use a retryable close for shutdown and reserve `4401` for invalid or revoked credentials.

- [P2] Make mobile session creation retries idempotent — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/lib/session-launch.ts:99-105
  If the phone disconnects while an SDK driver is starting, the backend can still finish the original launch because the pairing remains valid. A retry that lists sessions before the first launch is published finds nothing and sends a second `SESSION_CREATE`, leaving two live sessions for one launch. Reuse a client-generated launch ID on retries and have the backend return the original in-flight or completed result.

- [P2] Retain reviewed staged diffs across status refreshes — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/components/MobileGitSheet.tsx:115-118
  If a user reviews a staged file, the desktop re-stages different contents at the same path, and the user taps Refresh before committing, the refresh discards the reviewed patch without showing the new one. The commit preflight then sees the same file path and status and commits the unreviewed contents. A component check reproduced `GIT_COMMIT` without a second diff request. Keep reviewed patches for unchanged entries in the same checkout so preflight can compare them.

- [P2] Let TUI users recover from failed worktree setup — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/session-lifecycle.ts:1217-1223
  A nonzero init command now leaves the task in a persistent failed state, and this guard rejects TUI agent launches even though they explicitly request CLI mode. The TUI task detail still labels the worktree `initializing` and offers no way to invoke `TASK_DISABLE_FAILED_WORKTREE`, so a TUI-only user has to switch clients to recover the task. Show the failure and expose the same explicit main-checkout recovery action in the TUI.

- [P2] Evict closed SDK session data from mobile memory — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/App.tsx:74-76
  On mobile, closing a session or receiving `SESSION_EXITED` drops its status but never evicts its transcript, loaded tool output, or draft from `useSdkSessionStore`. Opening and closing sessions in the same PWA instance therefore keeps accumulating data that cannot be reopened. Use `forgetSession` for confirmed closes, as desktop already does, and prune removed sessions after reconnect to cover exit events missed while offline.
