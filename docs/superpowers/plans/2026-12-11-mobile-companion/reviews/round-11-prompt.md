# Plan Review Request — Round 11 (TSK-11 Mobile companion and SDK sessions)

Both findings from Round 10 (1 blocker and 1 major, 0 minors: `docs/superpowers/plans/2026-12-11-mobile-companion/reviews/round-10.md`, triaged in `round-10-triage.md`) have been folded into the working copies of the spec, plan index, `handoff.md`, and Sections `01` and `06`.

## Documents to review

- Spec: `docs/superpowers/specs/2026-12-11-mobile-companion-design.md`
- Plan index: `docs/superpowers/plans/2026-12-11-mobile-companion.md`
- Handoff & chain: `docs/superpowers/plans/2026-12-11-mobile-companion/handoff.md`, `docs/superpowers/plans/2026-12-11-mobile-companion/chain.md`
- Round 10 report & triage: `docs/superpowers/plans/2026-12-11-mobile-companion/reviews/round-10.md`, `docs/superpowers/plans/2026-12-11-mobile-companion/reviews/round-10-triage.md`
- Sections `01` through `10` under `docs/superpowers/plans/2026-12-11-mobile-companion/`.

## What to verify in Round 11

1. Verify both Round 10 findings hold cleanly and consistently:
   - B1: The driver's queued `onExit` cleanup closure checks `launch.aborted || !isPublishedGeneration(sessionId, launch.generation)` **inside** the queued closure before touching any `SessionRef` or `.sdk.jsonl`, tested with a driver exit firing while the owner write is suspended and pairing is revoked.
   - M1: `SessionRef` carries optional `generation?: string` on live SDK refs, `publishedLiveGenerations` maps `sessionId -> { generation, ownerKey }` (updated on publish and `moveSession`, cleared on close/abort), and `filterTaskSessions` / `filterProjectSessions` match BOTH `session.generation` AND the filtered `ownerKey`, tested by releasing a paused `TASK_LIST`/`PROJECT_LIST` read after rollback, a successful retry, and a move.
2. Report ONLY genuine remaining **Blockers**, **Majors**, or **Minors** against Taskflow `f2dcf667` with exact `file:line` evidence. If zero critical, blocking, or major findings remain, state clearly that the plan is ready for implementation.
