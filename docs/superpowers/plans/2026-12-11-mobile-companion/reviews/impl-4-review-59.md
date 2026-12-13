Two in-memory reproductions confirmed excessive event volume for streamed multi-file edits and incorrect file attribution for aggregate patches. Backend typechecking and all 16 ACP protocol tests passed; the read-only sandbox blocked tests that require temporary files.

Full review comments:

- [P2] Emit only changed file cards for streamed ACP diffs — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:2536-2538
  When an ACP tool streams one diff per file, this loop re-emits every file card accumulated so far. A fake peer streaming 1,000 small diffs produced 500,501 upserts and about 186 MiB of serialized events before WebSocket framing. `SdkSessionManager` persists and broadcasts each upsert, so a large edit can flood subscribers and force unrelated transcript history out of the retained log. Emit only new or changed cards for each chunk, then settle their statuses at turn completion.

- [P2] Keep pathless aggregate patches off single-file cards — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:949-953
  When an ACP v2 diff contains a multi-file patch and an empty `changes` array, the protocol decoder emits one pathless patch entry. This branch assigns that entire patch to the first reported location. In a two-file reproduction, `b.txt`'s hunks appeared under `a.txt`, with no separate `b.txt` card. Render the patch as aggregate when its hunks cannot be attributed to one file, even if it is the only diff entry ([canonical item contract](docs/superpowers/specs/2026-12-11-mobile-companion-design.md#L86)).
