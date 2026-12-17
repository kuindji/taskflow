Changes required: switching layouts can lose the active workspace, live updates can erase a task draft, and the seed script can modify an existing checkout. The 24 focused tests and mobile typecheck passed; the UI findings were verified by code inspection, not on a simulator.

Full review comments:

- [P2] Preserve the active workspace when the layout changes — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/navigation/HomeSplit.tsx:98-109
  Select a task in the iPad split layout, then narrow the window below 700 pt. The compact sidebar reads only `expandedId`, so it shows no expanded task or reopens an older one. Going back to split can likewise restore the old `selectedId` instead of the task just opened in compact mode. Carry the current workspace across the breakpoint in both directions, as required by the [layout plan](docs/superpowers/plans/2026-12-16-native-mobile-app/05-sidebar-layout.md#L207).

- [P2] Don't reset an open task draft when its defaults change — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/sidebar/NewTaskSheet.tsx:87-95
  If the desktop archives the task that supplied the New Task sheet's default project while someone is typing, `HomeSplit` drops that selection and the default can change to the first project. This effect then erases the title and description and resets the worktree and agent choices. Initialize the form only when the sheet opens; if a current choice becomes invalid, update that choice without clearing the draft.

- [P2] Unfold the destination project when opening a new task — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/navigation/HomeSplit.tsx:157-161
  On a compact screen, fold a project and create a task in it with “No agent.” The sheet closes and sets `expandedId`, but the sidebar omits every task row under the folded project, so the newly created task is not shown. Unfold the destination project as part of opening the task so the [new-task flow](docs/superpowers/plans/2026-12-16-native-mobile-app/05-sidebar-layout.md#L206) actually reveals it.

- [P2] Reject existing repositories before writing seed fixtures — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/scripts/dev-seed.ts:123-131
  If `--repos-dir` already contains a `taskflow-demo` checkout, `mkdir({ recursive: true })` accepts it and the script overwrites its README and changes its Git identity. The subsequent `git commit` can also include changes already staged there. The [seed plan](docs/superpowers/plans/2026-12-16-native-mobile-app/05-sidebar-layout.md#L159-L162) calls for scratch repositories; require fresh fixture directories or verify ownership before modifying them.

- [P2] Distinguish a failed archive fetch from an empty archive — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/sidebar/ArchivedScreen.tsx:28-40
  Opening Archived while the phone is reconnecting makes `loadArchivedTasks` return `false`. The screen ignores that result and shows “No archived tasks” if there is no cache. Reconnecting keeps the same transport object, so the mount effect does not retry and the false empty state persists until a manual refresh. Handle the failed result and refresh on the transport's gated reconnect.

- [P3] Scope worktree recovery feedback to the selected task — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/workspace/WorkspacePane.tsx:39-42
  In the split pane, switching directly from one failed-worktree task to another reuses the recovery box. If the first task's request is pending or has failed, the second task inherits its disabled button or inline error. Key the recovery box by `rootTaskId` so that feedback stays with the task whose recovery was requested.

- [P3] Drop cached Git stats for worktrees removed while offline — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/lib/sidebar-model.ts:111-119
  If the phone caches stats during worktree initialization and disconnects before setup fails, it misses the `stats: null` event from `ChangeTracker.untrack()`. The reconnect replay only includes still-tracked targets, so after recovery switches the task to the main checkout, the sidebar can keep showing the abandoned worktree's branch and diff counts. Invalidate cached task stats when the refreshed worktree state no longer owns them.
