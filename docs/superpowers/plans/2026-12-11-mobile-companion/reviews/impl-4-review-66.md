Targeted checks reproduced a blocked approval, incorrect usage totals, and a reasoning-effort reset undone on resume. The backend typecheck and 112 focused tests passed; the broader run was blocked by sandbox restrictions on temporary-directory creation.

Full review comments:

- [P2] Count each file once in ACP approval previews — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-protocol.ts:2115-2120
  When a patch reports absolute paths in `locations` and workspace-relative paths in `patchText`, the preview counts both spellings as separate files. A codec check with 33 files counted 66 targets and set `detailTruncated`, leaving the user on Manual approval with no way to approve the edit. Deduplicate equivalent targets before applying the 64-file display limit.

- [P2] Preserve cumulative tokens in streamed ACP usage — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:2357-2363
  When an ACP peer reports per-turn token counters directly in `usage_update` rather than in `turnUsage`, the driver publishes those counters as session totals. A fake peer that completed a 100-token turn and reported 5 tokens in the next turn produced a live total of 5, and crash recovery restored 5 instead of 105. Build the live total from accumulated usage and the active turn regardless of which supported field supplied the counters.

- [P2] Keep Antigravity effort resets across resume — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:4028-4031
  On an Antigravity peer that uses legacy model IDs for effort, resetting a launch-time effort override switches to the base model and persists `effort: ""`. Resume treats that clear as missing and falls back to the original launch effort. A fake peer confirmed that resetting `high` succeeded in the live session but reopening it selected the `-high` model again. Preserve the explicit clear through transcript recovery and compaction so it suppresses the launch fallback.
