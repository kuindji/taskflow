Two reproduced restore defects can hide retained search results or report unfinished background commands as successful. The focused SDK suite and backend typecheck passed; the broader services suite was blocked by read-only sandbox permissions.

Full review comments:

- [P2] Retry restoring grep headers after trimming the log — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/task-store.ts:1782-1788
  When compaction drops a grouped grep header, `syncSearchHeaderDelta` can refuse to save it because the retained tail still fills the byte budget. If the next record trimmed belongs to another item, the header is never retried even though there is now room. I reproduced this at the production 24 MiB retention limit: the search card and its `Line N:` rows survived, but the restored card had no matches because the file header was missing. Retry pending headers after the tail budget is finalized.

- [P2] Do not mark background commands successful on restore — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/sdk-session-manager.ts:1121-1124
  If Taskflow restarts after a Claude turn finishes but before its background command reports a result, hydration marks the command `completed` just because its parent turn completed. The Claude driver deliberately leaves background work running until its own result arrives (`claude-driver.ts:2932–2934`). A replay containing a running command and a completed turn now shows success despite having only partial output and no exit result. Restrict this inference to ACP items or preserve the background command's unresolved status.
