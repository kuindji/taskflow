Changes required: reconnect pruning can erase an unsent draft, and Git preflight can reject the sheet’s own staging changes. Both regressions reproduced with mocked transport responses; the full mobile suite was blocked by the sandbox’s temporary-directory restriction.

Full review comments:

- [P2] Preserve drafts when reconnect lists temporarily omit a live session — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/lib/sdk-session-cache.ts:22-24
  If the phone reconnects while desktop moves a live session from a task to a project, `PROJECT_LIST` can return before the destination is updated and `TASK_LIST` after the source is cleared. `pruneSdkSessions` treats that temporary absence as a close and deletes the unsent draft. I reproduced the loss with those responses followed by `PROJECT_UPDATED`: the session reappeared, but its draft did not. Preserve drafts during list-based pruning and delete them only after confirming the session has closed.

- [P2] Invalidate stale Git reviews after the sheet changes staging — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/components/MobileGitSheet.tsx:123-126
  For a partially staged file, opening its staged diff and then tapping **Stage all** leaves the path in `stagedFiles` but changes its patch. The refresh retains the old patch, so I reproduced **Commit Staged** being rejected as an external edit even though the sheet itself made the change. Invalidate reviews for the patches affected by successful in-sheet staging operations, while keeping reviews across a plain Refresh.
