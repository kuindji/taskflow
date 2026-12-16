# Plan review round 6: triage

Round 5 fixes resolved except R5-04 (moved sessions).

| ID | Verdict | Evidence | Fix |
|---|---|---|---|
| R5-04 | Confirmed | Desktop moves live sessions between tasks (`session-lifecycle.ts` ~line 3247). | §7: the index is rebuilt from current visible owners; a separate `lastVisibleOwner` serves only exit labels. Move test added. |
| R6-01 | Confirmed | `TASKFLOW_UI_ORIGINS` gates the renderer's origin (`index.ts` ~line 215). | §6, §7: set the origin, pin Vite to 5199, preflight. |
| R6-02 | Confirmed | The incompatible screen had no way out. | §4: "Switch machine" plus a cold-start test. |
| R6-03 | Confirmed | `TASK_CREATE` persists, then starts the worktree, with no dedupe (`handlers/task.ts` ~line 113). | §1 T5: `createId` with `retryCreate()`. §2 T3c: dedupe via `createLaunchDedupe`. §5: the footer. |
| R6-04 | Confirmed | mobile-core had no typecheck script. | §1 T2 manifest and the T6 gate. |
