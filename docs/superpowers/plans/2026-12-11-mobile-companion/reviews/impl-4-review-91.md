The backend typecheck and all 18 ACP protocol tests passed, but a production-limit compaction check reproduced incorrect restoration of streamed search results.

Review comment:

- [P2] Preserve search cards when compaction trims their upsert — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/task-store.ts:1794-1803
  When pinned session records push a streamed `file_search` upsert out of the retained tail, the strict size check rejects its replacement because the original card already contains only metadata. I reproduced this at the production compaction limit: the log retained search output deltas but no search upsert. On restart, `applyDeltaToState` restores those deltas as an unnamed command, losing the query and structured matches. Keep a search checkpoint whenever its output deltas survive, even if the checkpoint is not smaller than the original.
