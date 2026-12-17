Changes required: compact task creation can leave the new task offscreen, and resizing can reopen a workspace the user closed. All 205 focused tests, the mobile typecheck, and scoped lint passed; no simulator was run.

Full review comments:

- [P2] Scroll newly created tasks into view on compact layouts — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/navigation/HomeSplit.tsx:173-174
  On an iPhone, create a task with “No agent” in a project below the visible part of the sidebar. The sheet closes and the task is expanded in the list data, but the list stays at its previous scroll position, so the user sees no result until they find the task manually. Scroll to the new row once it is in the list so the [new-task flow](docs/superpowers/plans/2026-12-16-native-mobile-app/05-sidebar-layout.md#L206) actually reveals it.

- [P2] Carry a cleared workspace selection across layout changes — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/lib/workspace-selection.ts:94-97
  Select a task in split view, narrow the window, collapse that task, and widen again. The reducer treats `expandedId === null` as a no-op, so split view reopens the task the user just closed. Copy the active workspace ID even when it is `null` so resizing preserves the current state rather than restoring a stale selection ([layout plan](docs/superpowers/plans/2026-12-16-native-mobile-app/05-sidebar-layout.md#L207)).

- [P3] Limit live Git-stat pruning to tasks affected by the event — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile-core/src/mobile-store.ts:581-585
  When a cached archived task is restored while the phone is offline, an unrelated `TASK_UPDATED` arriving between the reconnect Git-stat replay and the `TASK_LIST` reply can delete the restored task’s fresh stats. I reproduced this ordering: the active snapshot restores the row but cannot recover its diff counts, which stay missing until another Git update or reconnect. Limit live pruning to tasks affected by the event, then reconcile the full snapshot for the [Git badge](docs/superpowers/plans/2026-12-16-native-mobile-app/05-sidebar-layout.md#L98-L102).

- [P3] Validate both seed directories before creating either repository — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/scripts/dev-seed.ts:213-215
  If `taskflow-demo` is absent but `mailtray-demo` is nonempty, the script initializes and commits `taskflow-demo` before rejecting the second directory. After clearing the original blocker, retrying in the same location still fails because the first run left a nonempty `taskflow-demo`. Preflight both paths before writing either one, as specified in the [seed triage](docs/superpowers/plans/2026-12-16-native-mobile-app/reviews/s5-triage.md#L8).
