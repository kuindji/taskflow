A lost recovery reply can leave New Task stuck even though the backend successfully switched to the main checkout. All 208 focused tests and the mobile typecheck passed; no simulator was used.

Full review comments:

- [P2] Verify the checkout state before retrying recovery — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/sidebar/NewTaskSheet.tsx:494-498
  If the Mac disables the failed worktree but the phone loses the reply, New Task stays on the failure screen. I reproduced that tapping “Use the main checkout” again returns “Task does not have a failed worktree to disable,” leaving no way to start the selected agent from the sheet. On an ambiguous failure, re-read the task and, if its worktree is already disabled, show the [explicit launch confirmation](docs/superpowers/plans/2026-12-16-native-mobile-app/01-mobile-core.md#L217) instead of resending the mutation.

- [P3] Label the Git behind count as relative to upstream — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/sidebar/ExpandedWorkspace.tsx:40-43
  `GitService.status()` takes `behind` from Git’s `branch.ab` record, which compares the current branch with its configured upstream. Expanding a checkout that is two commits behind `origin/release` therefore says “2 behind main,” even if it is not behind `main` at all. The [planned label](docs/superpowers/plans/2026-12-16-native-mobile-app/05-sidebar-layout.md#L182) doesn't match the data; use “behind upstream” unless the backend provides the actual comparison ref.

- [P3] Virtualize the archived task list — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/sidebar/ArchivedScreen.tsx:124-135
  `TASK_LIST_ARCHIVED` returns the entire archive, and this `ScrollView` mounts a native card and several text views for every task on open. For a long-lived workspace with hundreds or thousands of archived tasks, that makes initial rendering and view memory grow with the full archive rather than the viewport. Reuse the sidebar’s `LegendList` to render only visible cards and nearby rows.
