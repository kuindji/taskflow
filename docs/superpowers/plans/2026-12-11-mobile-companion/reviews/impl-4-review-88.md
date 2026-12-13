Compaction can make retained search results disappear from the restored transcript. Backend typechecking and 244 SDK tests passed; the store integration tests were blocked by the read-only sandbox.

Review comment:

- [P2] Preserve grep file headers across split log checkpoints — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/task-store.ts:1267-1274
  When log compaction cuts through a grouped grep result, `advanceSearchGroupPath` receives each discarded delta independently and can mistake the continuation of a match line for a new line, clearing the active file header. I reproduced this at the production compaction limit: the restored search card had no matches or count even though item detail still contained the retained `Line N:` rows. Carry partial lines across the [4 KiB checkpoints](docs/superpowers/specs/2026-12-11-mobile-companion-design.md#L107) and skip any leading partial row when restoring the group header.
