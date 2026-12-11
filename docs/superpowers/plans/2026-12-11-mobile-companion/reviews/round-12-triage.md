# Plan Review Round 12 Triage (TSK-11)

Reviewer: `gpt-6.2-sol` (`reviews/round-12.md`). Zero blockers; 1 major and 1 minor checked against Taskflow `f2dcf667`.

## Major

1. **`MASTER_SESSIONS_LIST` bypassed the publication visibility gate** — **confirmed** (`task-store.ts:286`, `handlers/session.ts:113`, reproduced with `KeyedQueue`). Fix: extract one shared `filterOwnerSessions(sessions, ownerKey)` helper applied across `filterTaskSessions`, `filterProjectSessions`, AND `filterMasterSessions` (`handlers/session.ts:113` `MSG.MASTER_SESSIONS_LIST` and `broadcastOwner` for `master`), applying the exact same `publishedLiveGenerations` + `priorInterruptedRefs` gate to all three owner kinds; add a test calling `MASTER_SESSIONS_LIST` while a resumed master SDK session write is suspended and rolls back. (Spec §1, S01)

## Minor

1. **Paused-list test matrix mixed fresh-create and task/project resume fixtures** — **confirmed** (`session-lifecycle.ts:409,1132`, `handlers/project.ts:39`). Separated into: (a) fresh `SESSION_CREATE` omitted during pending-write/rollback, (b) task-owned `SESSION_RESUME` fixture testing `TASK_LIST` generation/owner isolation + `{ taskId, projectId }` owner lookup + task-log `200`/`401`, and (c) project-owned `SESSION_RESUME` fixture testing `PROJECT_LIST` generation/owner isolation + `{ projectId }` owner lookup. (S06)
