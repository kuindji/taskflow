# Plan Review Request — Round 8 (TSK-11 Mobile companion and SDK sessions)

All 1 blocker and 2 majors (0 minors) from Round 7 (`docs/superpowers/plans/2026-12-11-mobile-companion/reviews/round-7.md`, triaged in `round-7-triage.md`) have been folded into the working copies of the spec, plan index, `handoff.md`, and Sections `01` and `06`.

## Documents to review

- Spec: `docs/superpowers/specs/2026-12-11-mobile-companion-design.md`
- Plan index: `docs/superpowers/plans/2026-12-11-mobile-companion.md`
- Handoff & chain: `docs/superpowers/plans/2026-12-11-mobile-companion/handoff.md`, `docs/superpowers/plans/2026-12-11-mobile-companion/chain.md`
- Round 7 report & triage: `docs/superpowers/plans/2026-12-11-mobile-companion/reviews/round-7.md`, `docs/superpowers/plans/2026-12-11-mobile-companion/reviews/round-7-triage.md`
- Sections `01` through `10` under `docs/superpowers/plans/2026-12-11-mobile-companion/`.

## What to verify in Round 8

1. Verify every Round 7 finding holds cleanly and consistently:
   - B1: Live-ref publication checks active pairing before writing the ref AND synchronously right after the owner file write resolves (BEFORE `owners.set`, `broadcastOwner`, or initial `prompt`), rolling back the persisted ref with no broadcast, driver teardown, and zero prompt invocations if revoked while the write was pending (tested both with and without an initial prompt).
   - M2: `sdk-agent` token scope resolves via `getSessionOwner(sessionId) ?? getStartingOwner(sessionId)` (startup reservation before live map registration, then live map across moves), and the pre-live revocation test first asserts `200` on task-log BEFORE revocation and `401` AFTER revocation.
   - M3: `MSG.TASK_DISABLE_FAILED_WORKTREE` is resumable when the root task is Failed OR already Disabled while any subtask under `rootTaskId` still has a failed worktree, tested with an injected child-write failure followed by a clean retry.
2. Report ONLY genuine remaining **Blockers**, **Majors**, or **Minors** against Taskflow `f2dcf667` with exact `file:line` evidence. If zero critical, blocking, or major findings remain, state clearly that the plan is ready for implementation.
