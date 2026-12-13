Changes required: targeted reproductions showed missing hunks, stale tool arguments, and quadratic processing during bulk diff streams. All 229 SDK tests and the backend typecheck passed.

Full review comments:

- [P2] Avoid rebuilding all file cards for each streamed diff — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:2547-2553
  When one ACP v2 tool streams one diff per file, each chunk rebuilds and compares every file card seen so far. The upsert count is linear, but the backend work is still quadratic: a fake peer took about 1.0 second for 3,000 chunks and 5.3 seconds for 6,500, before persistence or WebSocket delivery. Update only the affected cards so bulk edits do not delay unrelated backend requests.

- [P2] Preserve earlier hunks when ACP streams edits to the same file — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:2521-2526
  When an ACP v2 tool streams distinct patch blocks for the same file, matching by path replaces the earlier patch even if the new block edits a different hunk. A two-chunk reproduction left only the second hunk in the completed [file-change card](docs/superpowers/specs/2026-12-11-mobile-companion-design.md#L86), so the transcript no longer shows the full edit. Accumulate distinct patch blocks rather than treating every same-path chunk as a replacement.

- [P2] Publish tool updates that change only the arguments — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:748-754
  When an ACP `tool_call_update` supplies or corrects `rawInput` without changing the status, title, or output, the equality check ignores the resulting `inputJson` change and suppresses the upsert. A fake peer updated a completed tool call's arguments, but the transcript still showed the old arguments after the turn ended. Include `inputJson` in the comparison so the recorded [tool call](docs/superpowers/specs/2026-12-11-mobile-companion-design.md#L89) reflects the peer's update.
