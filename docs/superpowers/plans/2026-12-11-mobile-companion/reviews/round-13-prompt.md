# Plan Review Request — Round 13 (TSK-11 Mobile companion and SDK sessions)

Both findings from Round 12 (0 blockers, 1 major, 1 minor: `docs/superpowers/plans/2026-12-11-mobile-companion/reviews/round-12.md`, triaged in `round-12-triage.md`) have been folded into the working copies of the spec, plan index, `handoff.md`, and Sections `01` and `06`.

## Documents to review

- Spec: `docs/superpowers/specs/2026-12-11-mobile-companion-design.md`
- Plan index: `docs/superpowers/plans/2026-12-11-mobile-companion.md`
- Handoff & chain: `docs/superpowers/plans/2026-12-11-mobile-companion/handoff.md`, `docs/superpowers/plans/2026-12-11-mobile-companion/chain.md`
- Round 12 report & triage: `docs/superpowers/plans/2026-12-11-mobile-companion/reviews/round-12.md`, `docs/superpowers/plans/2026-12-11-mobile-companion/reviews/round-12-triage.md`
- Sections `01` through `10` under `docs/superpowers/plans/2026-12-11-mobile-companion/`.

## What to verify in Round 13

1. Verify both Round 12 findings hold cleanly and consistently:
   - Major: One shared `filterOwnerSessions(sessions, ownerKey)` applies the `publishedLiveGenerations` + `priorInterruptedRefs` visibility gate across `filterTaskSessions`, `filterProjectSessions`, AND `filterMasterSessions` (`handlers/session.ts:113` `MSG.MASTER_SESSIONS_LIST` and master broadcasts), tested across task, project, and master owners.
   - Minor: Section 06's test matrix separates fresh mobile `SESSION_CREATE`, task-owned `SESSION_RESUME` (`TASK_LIST` generation/owner isolation + `{ taskId, projectId }` + task-log), and project-owned `SESSION_RESUME` (`PROJECT_LIST` generation/owner isolation + `{ projectId }`).
2. Report ONLY genuine remaining **Blockers**, **Majors**, or **Minors** against Taskflow `f2dcf667` with exact `file:line` evidence. If zero critical, blocking, or major findings remain, state clearly that the plan is ready for implementation.
