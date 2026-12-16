# Plan review round 5: triage

All round 4 fixes resolved.

| ID | Verdict | Evidence | Fix |
|---|---|---|---|
| R5-01 | Confirmed | An unanchored `ios/` also matches `modules/*/ios/`. | §3: anchored `/ios/`, plus a `git check-ignore` check before the T2 commit. |
| R5-02 | Confirmed | `reconnect-policy.ts`: `needed` is cleared on success, and `retryNow()` returns while `!needed`. | §1 T2: `start()` before `retryNow()` when retiring an open socket. Test with the real policy. |
| R5-03 | Confirmed | `textTruncated` exists on SDK items (`types/sdk.ts` ~lines 25–38). The desktop has "Load full message". | §6: a `truncated` row flag and "Load full message". |
| R5-04 | Confirmed | `TASK_LIST` includes subtasks, and the detector indexed all of them. | §7: index top-level tasks and projects only. Test added. |
