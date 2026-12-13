Backend typechecking and all 106 focused tests passed. Targeted reproductions still showed excessive transcript writes, quadratic patch processing, and duplicate completed patch cards.

Full review comments:

- [P2] Stream same-file patch additions without replaying the full diff — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:2699-2705
  When an ACP tool streams many hunks for one file, every chunk upserts the entire accumulated diff. A fake peer delivered 1,000 hunks totaling about 250 KiB, but the driver emitted about 124 MiB of diff text. `SdkSessionManager` persists every upsert, so one edit can evict unrelated history from the [32 MiB session log](docs/superpowers/specs/2026-12-11-mobile-companion-design.md#L105-L108). Emit append-only deltas for new hunks and reserve full upserts for replacements or completion.

- [P2] Reuse the patch operation index across streamed chunks — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:2563-2568
  When a bulk edit supplies the full `rawInput.patchText` up front and then streams one diff per file, this call reparses the unchanged patch and rebuilds its path index for every chunk. A fake peer took 547 ms for 1,000 files and 2.09 s for 2,000, versus 47 ms for 2,000 without `patchText`. This synchronous work delays unrelated backend requests. Build the index once per tool input revision and reuse it across chunks.

- [P2] Keep the aggregate patch card ID stable through completion — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:853-857
  When an edit starts with one pathless aggregate patch, streams a per-file diff, and then sends a status-only completion, the aggregate card changes from the base tool ID to `:patch`. The old card is settled rather than removed, so the transcript shows the same patch twice as separate completed cards. A fake peer reproduced both cards with identical output. Reuse the existing aggregate card ID when the tool gains additional diff entries.
