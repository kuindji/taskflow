Resuming an interrupted ACP search can omit results that were already checkpointed. Backend typechecking and 84 focused tests passed; the read-only sandbox blocked the other 36 tests from writing fixtures.

Review comment:

- [P2] Preserve grouped grep context in search checkpoints — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/sdk-session-manager.ts:1293-1302
  If an ACP search publishes a file header and its first match in an upsert, then streams more matches for that file, Taskflow reconstructs the checkpoint prefix from the first match and loses the original group header. I reproduced a restart that restored one match even though both had been checkpointed; uninterrupted completion showed two. Preserve the raw prefix or checkpoint structured matches so recovery can associate continuation lines with their file, as required by the [streaming checkpoint contract](docs/superpowers/specs/2026-12-11-mobile-companion-design.md#L107).
