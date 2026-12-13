SDK log compaction can restore search matches under the wrong file path. Backend typechecking, scoped lint, and 100 ACP driver and protocol tests passed; the sandbox blocked filesystem-backed tests from creating temporary directories.

Review comment:

- [P2] Preserve split first grep headers during SDK log compaction — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/task-store.ts:1848-1852
  When compaction cuts through the first file header in a streamed OpenCode grep result, this loop skips reassembly because no previous group is active. I reproduced this with a log over 32 MiB compacted to 24 MiB: splitting `src/new.ts:` across the cut restored both matches under `w.ts`. Reassemble partial headers for retained search items even when no previous group header was emitted.
