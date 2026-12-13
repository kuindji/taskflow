Reproduced an ACP v2 resume sequence that drops the first reply and a streamed file read that generates enough redundant writes to evict transcript history. Backend typechecking and 53 focused tests passed; broader tests were blocked by sandbox restrictions on temporary-directory creation.

Full review comments:

- [P2] Keep ACP resume state sync from completing the next turn — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:1191-1197
  When an ACP v2 peer sends a delayed resume `idle` after the first prompt is dispatched, this timer treats it as turn completion if the peer takes more than 50 ms to report `running` or emit output. A fake peer reproduced the turn being marked complete and its subsequent reply being dropped. The [ACP turn contract](docs/superpowers/plans/2026-12-11-mobile-companion/04-driver-acp.md#L35-L42) distinguishes resume state sync from foreground completion; elapsed time alone does not establish which one arrived.

- [P2] Emit content deltas for streamed ACP file reads — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:1507-1511
  When an ACP peer streams a file read, this branch emits the entire accumulated file on every chunk because it only uses deltas for command and generic tool output. A 1 MiB read in 4 KiB chunks produced about 128 MiB of upserts, which `SdkSessionManager` persists individually, forcing repeated compaction of the 32 MiB transcript and evicting earlier history. Emit `item.delta` events for the file read’s `content` field so it uses the existing [delta coalescer](docs/superpowers/plans/2026-12-11-mobile-companion/01-sdk-session-core.md#L38).
