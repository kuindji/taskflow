Changes required for the preview: DOM checks reproduced incorrect task navigation, inconsistent session switching, and a simulated commit that leaves committed files staged. These findings concern the approval preview, not the production PWA.

Full review comments:

- [P2] Remove committed files from the Git preview — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/docs/superpowers/plans/2026-12-11-mobile-companion/previews/app.js:940-946
  Clicking `Commit staged (2)` reports success and increments the push count, but both files remain staged and the same commit can be repeated indefinitely. Update the mock file list after a commit so staged-only commits leave unstaged and untracked files untouched, and the counts and diff selection reflect what remains.

- [P2] Open the workspace for the selected Home task — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/docs/superpowers/plans/2026-12-11-mobile-companion/previews/app.js:185-193
  Clicking `Reconnect heartbeat backoff` or any other sample task opens the `Mobile Companion App` workspace, whose Changes button points to `task/mobile-companion`. All rows share a handler that ignores which task was selected. Either show the selected task's workspace or make only the row with a matching workspace fixture interactive.

- [P2] Switch the chat and composer with the selected session — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/docs/superpowers/plans/2026-12-11-mobile-companion/previews/app.js:309-314
  Selecting `Codex` changes the selected pill and prompt placeholder, but the composer still offers Claude models and retains the previous session's draft, timeline, and pending decisions. The owner cannot evaluate the session switcher requested by [Task 0](docs/superpowers/plans/2026-12-11-mobile-companion/08-mobile-companion-pwa.md#L13) while those controls show data from the other session.

- [P2] Show a result when the New Task preview is submitted — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/docs/superpowers/plans/2026-12-11-mobile-companion/previews/app.js:218-223
  Submitting a valid task only closes the sheet, making `Create task` indistinguishable from Cancel. The list does not show the entered title, and the failed-worktree banner advertised as reachable from the New Task flow is only reachable from its workbench chip. Show a mock creation result or the relevant worktree state without calling a backend.

- [P2] Move keyboard focus into the New Task sheet — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/docs/superpowers/plans/2026-12-11-mobile-companion/previews/app.js:140-145
  When a reviewer opens New Task with the keyboard, focus stays on the opener behind the overlay. Tab then reaches background task buttons before the form, and activating one can navigate away while the sheet is open. Move focus into the sheet, keep the covered controls out of the tab order, and restore focus when the sheet closes.

- [P3] Keep the selected file when reopening the Diff tab — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/docs/superpowers/plans/2026-12-11-mobile-companion/previews/app.js:771-775
  Open `icon-512.png`, switch to Files, then reopen `Diff preview`: the panel shows `mobile-client.ts` instead of the selected image's binary notice. The in-phone tab should preserve the selected file; only the separate `Unified diff` workbench preset needs to choose a text fixture.

- [P3] Reset the failed-worktree preset when revisiting it — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/docs/superpowers/plans/2026-12-11-mobile-companion/previews/app.js:161-166
  After clicking `Use main checkout` and dismissing the banner, selecting the `Failed worktree banner` preset again still shows the success message and the recovery button. Restore the failure fixture when the reviewer explicitly selects that preset so they can revisit the error design without reloading.

- [P3] Report clipboard success only after copying — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/docs/superpowers/plans/2026-12-11-mobile-companion/previews/app.js:351-356
  Both the code and plan Copy buttons display `Copied` without writing anything to the clipboard. A reviewer who tries to paste gets the previous clipboard contents instead. Copy the displayed text before showing success, or disable the controls if copying is out of scope for the preview.
