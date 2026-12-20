# Section 3 review triage

## Round 1 — both findings confirmed and fixed

- **ACP render retention:** Confirmed in `buildCanonicalToolItem`: `prevTool` carried the previous output/input, but omitted `htmlRender`; the content-chunk branch replaced its canonical cache with that rebuilt item. Added a real-driver regression that completes a render, streams a chunk, and repeats completion with summary text. It failed with `htmlRender: undefined` before the fix. The test now covers both text-only chunks and mixed text/image chunks. The shared builder carries the previous reference, so every rebuild preserves it without consuming the ledger again. Focused regression: 1 pass, 2 assertions.
- **Codex retention budget:** Confirmed in `retainToolMetadata`: each unrelated text call inserted into the map. Added a real-driver regression with an image-bearing item and a render-bearing item, followed by 64 MCP plus 64 dynamic text-only completions, then payload-free repeated completions. It failed because `outputImages` disappeared. The map now skips ordinary calls without retained media; render calls still retain terminal status for the resolver, under the same 64-item cap. Both image and render references survive. Focused regression: 1 pass, 2 assertions.

These repairs do not choose ACP wrapper normalization or resolve authentication. The Task 3.5 owner gate is unchanged. No additional live-agent runs were needed for these deterministic transcript regressions.

Parent validation after both fixes: 104 ACP and 68 Codex tests pass (172 total, each file in its own process); repository typecheck, scoped lint with the worktree ignore removed, formatter and `git diff --check` pass.

## Round 2 — implemented scope Clear; acceptance still gated

Sol 6.2 independently verified both repairs and found no new material Level 1 defects. Reviewer ran 265 fixture tests, including all three driver suites, and checked whitespace; all passed. No new findings to triage. Review artifact: `s3-review-2.md` at `921ba5f3`.

This clears the implemented scope only. Section 3's live acceptance is incomplete for OpenCode/Antigravity wrapper handling and Kimi authentication; those documented owner gates remain open. Stop the chain; do not start Section 4 until the owner/planner supplies the missing rules and the outstanding live checks pass.


## Round 3 — Antigravity follow-up Clear; Section 3 complete

Sol 6.2 independently reran all 132 ACP protocol/driver tests and checked the diff; all passed. No material Level 1 findings. Reviewer confirmed shared decoded identity for transcript/permission paths, narrow automatic approval of Taskflow HTML tools, sparse-update retention, and MCP errors preserving sibling render entries. Saved live Antigravity evidence confirms HTTP completion, no approval prompt, attached reference and stored HTML file.

No findings to fix. The owner deferred Kimi and OpenCode; Claude/Codex/Antigravity have all passed live. No remaining owner gate. Proceed to Section 4 under `chain.md`.
