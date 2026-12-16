# Plan review round 7: triage

Resolved: R5-04, R6-01, R6-02.

| ID | Verdict | Evidence | Fix |
|---|---|---|---|
| R6-03 | Confirmed | `createLaunchDedupe` replays the first promise's value, which is the pending snapshot. | §2 T3c: a replay re-reads the task from the store. Test added. |
| R6-04 | Confirmed | Isolated linker: the root has no `tsc`. | §1: `typescript` dev dependency in mobile-core. |
| R7-01 | Confirmed | The tracker's inactivity timeout (`tray-state-tracker.ts` ~line 84) turns a quiet PTY into `attention` within seconds. | §2: `source: "activity"` on tracker-derived broadcasts. §7: those never alert; hook statuses and exits do. |
| R7-02 | Confirmed (design) | `getId` route rearranging is unreliable on native stack. | §6: `openSession` with `sessionOpenAction` (none/push/replace), at most one Session route, versions pinned. Tests added. |
| R7-03 | Confirmed | `loadArchivedTasks` swallows errors (`mobile-store.ts` ~line 385). | §4: `archive-loader.ts` (loaded only on success, retried on reconnect). §5: `loadArchivedTasks` returns a boolean. Tests added. |
