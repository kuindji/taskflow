# Plan Review Request — Round 9 (TSK-11 Mobile companion and SDK sessions)

All 1 blocker and 3 majors (0 minors) from Round 8 (`docs/superpowers/plans/2026-12-11-mobile-companion/reviews/round-8.md`, triaged in `round-8-triage.md`) have been folded into the working copies of the spec, plan index, `handoff.md`, and Sections `01` and `06`.

## Documents to review

- Spec: `docs/superpowers/specs/2026-12-11-mobile-companion-design.md`
- Plan index: `docs/superpowers/plans/2026-12-11-mobile-companion.md`
- Handoff & chain: `docs/superpowers/plans/2026-12-11-mobile-companion/handoff.md`, `docs/superpowers/plans/2026-12-11-mobile-companion/chain.md`
- Round 8 report & triage: `docs/superpowers/plans/2026-12-11-mobile-companion/reviews/round-8.md`, `docs/superpowers/plans/2026-12-11-mobile-companion/reviews/round-8-triage.md`
- Sections `01` through `10` under `docs/superpowers/plans/2026-12-11-mobile-companion/`.

## What to verify in Round 9

1. Verify every Round 8 finding holds cleanly and consistently:
   - B1: Post-write revocation rollback distinguishes launch kind — fresh `SESSION_CREATE` removes the new ref, while `SESSION_RESUME` restores the original `interrupted` `SessionRef` (preserving its `.sdk.jsonl` transcript and resumability), with assertions that a later valid resume succeeds.
   - M1: In-memory `uncommittedPublishes` mask applied inside `filterTaskSessions` / `filterProjectSessions` prevents concurrent `TASK_LIST`/`PROJECT_LIST`/broadcasts from seeing an uncommitted live ref during the owner-write/rollback window, tested during that window.
   - M2: Synchronous `verifyAgentToken` calls a purely synchronous `getLiveOrStartingOwner(sessionId)` over in-memory `owners` and startup reservation maps (zero `Promise`s), exercised through the real HTTP boundary (`200` before revocation, `401` after).
   - M3: One shared predicate `canDisableFailedWorktree(taskStore, taskId)` is used identically across Spec §4, mobile allowlist, and handler, checking active root task Failed OR already Disabled while any active OR archived subtask under `rootTaskId` remains Failed, tested with an archived-child partial failure.
2. Report ONLY genuine remaining **Blockers**, **Majors**, or **Minors** against Taskflow `f2dcf667` with exact `file:line` evidence. If zero critical, blocking, or major findings remain, state clearly that the plan is ready for implementation.
