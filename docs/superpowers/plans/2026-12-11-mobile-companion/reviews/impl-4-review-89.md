SDK log compaction can restore grep matches under the wrong file. Backend typechecking and 244 SDK tests passed; the integration suites could not start because the sandbox denied temporary-directory creation.

Review comment:

- [P2] Preserve split grep headers during SDK log compaction — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/task-store.ts:1879-1887
  When the compaction boundary falls inside a filename header in streamed OpenCode grep output, this code discards the retained half of that header and leaves the previous file's header in place. I reproduced this with the production 32 MiB trigger and 24 MiB retention limit: after compaction, two matches from `src/new.ts` restored under `src/old.ts`. Reassemble the split line before deciding whether to discard it or use it as the new group header.
