# Section 8 Task 0 review triage (`impl-8-task0-review.md`)

Reviewer: Codex `gpt-6.2-sol` (`impl-8-task0-review.md`).
Result: 0 P0, 0 P1, 5 P2, 3 P3 (all preview-only interactions). All 8 confirmed and fixed.

1. **[P2] Remove committed files from the Git preview** — Confirmed. `gitCommitBtn` now splices out staged files (or all files when Stage all is on), updates `Files (N)` / `Changes` counts, disables Commit when empty, and refreshes the diff viewer.
2. **[P2] Open the workspace for the selected Home task** — Confirmed. Only `Mobile Companion App` (which matches the loaded workspace and git fixtures) navigates to Workspace chat; the other sample rows remain static list items without misleadingly opening the wrong workspace.
3. **[P2] Switch the chat and composer with the selected session** — Confirmed. Selecting `Codex` swaps to a dedicated Codex timeline (`#chatTimelineCodex`), updates the composer Model/Permission selects (`gpt-5.4`, `On request`), hides the Claude Interrupt button, and preserves per-session draft text.
4. **[P2] Show a result when the New Task preview is submitted** — Confirmed. Submitting `#newTaskForm` prepends the created task row into the selected project list on Home (and routes titles containing `fail` with worktree enabled to the failed-worktree banner).
5. **[P2] Move keyboard focus into the New Task sheet** — Confirmed. Opening `#newTaskSheet` sets `inert` on `#homeBgContent`, focuses `#ntTitle`, supports `Escape` to close, and restores focus to `#openNewTaskBtn` on close.
6. **[P3] Keep the selected file when reopening the Diff tab** — Confirmed. Clicking the in-phone `Diff preview` tab preserves `activeDiffPath` (including binary `icon-512.png`); only the workbench `Unified diff` preset chip switches to a text diff fixture.
7. **[P3] Reset the failed-worktree preset when revisiting it** — Confirmed. Selecting the `Failed worktree banner` preset resets the failure title, body, and `Use main checkout` button.
8. **[P3] Report clipboard success only after copying** — Confirmed. Both code and plan Copy buttons call `navigator.clipboard.writeText(...)` and show `Copied` only after the promise resolves.
