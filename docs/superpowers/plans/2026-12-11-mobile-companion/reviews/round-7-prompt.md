# Plan Review Request — Round 7 (TSK-11 Mobile companion and SDK sessions)

All 1 blocker, 3 majors, and 1 minor from Round 6 (`docs/superpowers/plans/2026-12-11-mobile-companion/reviews/round-6.md`, triaged in `round-6-triage.md`) have been folded into the working copies of the spec, plan index, `chain.md`, `handoff.md`, and Sections `01` and `06`.

## Documents to review

- Spec: `docs/superpowers/specs/2026-12-11-mobile-companion-design.md`
- Plan index: `docs/superpowers/plans/2026-12-11-mobile-companion.md`
- Handoff & chain: `docs/superpowers/plans/2026-12-11-mobile-companion/handoff.md`, `docs/superpowers/plans/2026-12-11-mobile-companion/chain.md`
- Round 6 report & triage: `docs/superpowers/plans/2026-12-11-mobile-companion/reviews/round-6.md`, `docs/superpowers/plans/2026-12-11-mobile-companion/reviews/round-6-triage.md`
- Sections `01` through `10` under `docs/superpowers/plans/2026-12-11-mobile-companion/`.

## What to verify in Round 7

1. Verify every Round 6 finding holds cleanly and consistently:
   - B1: Fresh mobile `SESSION_CREATE` re-checks active mobile pairing + active owner eligibility inside `sessionQueue` before publishing the live ref AND before dispatching the initial prompt; post-mint/pre-live revocation test asserts `401`, driver teardown, no live ref, and zero prompt invocations.
   - M1: `closeClientSession` uses explicit non-reentrant three-phase `sessionQueue` boundaries (check/mark closing/revoke/cancel inside queue -> await driver teardown & drain outside queue -> remove ref/delete log/broadcast inside queue).
   - M2: `GET /api/sessions/:sessionId/owner` is permitted for `principal === "sdk-agent"` strictly for its own `:sessionId`, and its authorized owner resolves dynamically via `sessionLifecycle.getSessionOwner(sessionId)` across `moveSession`.
   - M3: `MSG.TASK_DISABLE_FAILED_WORKTREE` resolves `rootTaskId = task.parentId ?? task.id` and clears via `setWorktree(rootTaskId, ...)` so `syncSubtaskWorktrees` updates parent and all subtasks atomically.
   - m1: `chain.md` Codex commands use repo-relative `docs/superpowers/plans/2026-12-11-mobile-companion/reviews/`.
2. Report ONLY genuine remaining **Blockers**, **Majors**, or **Minors** against Taskflow `f2dcf667` with exact `file:line` evidence. If zero critical, blocking, or major findings remain, state clearly that the plan is ready for implementation.
