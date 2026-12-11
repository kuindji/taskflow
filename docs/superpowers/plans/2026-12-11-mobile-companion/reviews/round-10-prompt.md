# Plan Review Request — Round 10 (TSK-11 Mobile companion and SDK sessions)

All 1 blocker, 2 majors, and 2 minors from Round 9 (`docs/superpowers/plans/2026-12-11-mobile-companion/reviews/round-9.md`, triaged in `round-9-triage.md`) have been folded into the working copies of the spec, plan index, `handoff.md`, and Sections `01`, `06`, and `08`.

## Documents to review

- Spec: `docs/superpowers/specs/2026-12-11-mobile-companion-design.md`
- Plan index: `docs/superpowers/plans/2026-12-11-mobile-companion.md`
- Handoff & chain: `docs/superpowers/plans/2026-12-11-mobile-companion/handoff.md`, `docs/superpowers/plans/2026-12-11-mobile-companion/chain.md`
- Round 9 report & triage: `docs/superpowers/plans/2026-12-11-mobile-companion/reviews/round-9.md`, `docs/superpowers/plans/2026-12-11-mobile-companion/reviews/round-9-triage.md`
- Sections `01` through `10` under `docs/superpowers/plans/2026-12-11-mobile-companion/`.

## What to verify in Round 10

1. Verify every Round 9 finding holds cleanly and consistently:
   - B1: Inside `sessionQueue.run(sessionId)` during revocation rollback, the aborted launch handle is marked `aborted = true` (making its `onExit` a no-op so restored refs/transcripts are never deleted), disk rollback runs, and ONLY AFTER exiting `sessionQueue.run(sessionId)` do driver teardown (`handle.close()`), write drain, and `resumingSessionIds` release run (no `KeyedQueue` deadlock).
   - M1: `filterTaskSessions` / `filterProjectSessions` gate visibility of `bootId === config.bootId && state === "live"` SDK refs on authoritative `publishedLiveSessions`, so even a paused `TASK_LIST`/`PROJECT_LIST` read that captured the disk write before rollback and resumes after rollback cannot surface a rolled-back live ref.
   - M2: `GET /api/sessions/:sessionId/owner` (`session-routes.ts:253`) resolves via startup-aware `getLiveOrStartingOwner(sessionId) ?? await getSessionOwner(sessionId)` while preserving `projectId` resolution via `taskStore.getTask(owner.taskId)`, tested through real HTTP before publication and after `moveSession`.
   - m1 & m2: Mobile `WorkspaceScreen` surfaces the archived-child worktree recovery button after refresh via `MSG.TASK_LIST_ARCHIVED`; with/without-prompt matrix applies only to `SESSION_CREATE` while `SESSION_RESUME` uses `{ sessionId }`.
2. Report ONLY genuine remaining **Blockers**, **Majors**, or **Minors** against Taskflow `f2dcf667` with exact `file:line` evidence. If zero critical, blocking, or major findings remain, state clearly that the plan is ready for implementation.
