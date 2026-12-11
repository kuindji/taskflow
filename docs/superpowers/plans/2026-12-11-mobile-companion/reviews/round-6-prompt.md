# Plan Review Request — Round 6 (TSK-11 Mobile companion and SDK sessions)

All 1 blocker, 3 majors, and 3 minors from Round 5 (`docs/superpowers/plans/2026-12-11-mobile-companion/reviews/round-5.md`, triaged in `round-5-triage.md`) have been folded into the working copies of the spec, plan index, `chain.md`, `handoff.md`, and Sections `01`, `06`, and `08`.

## Documents to review

- Spec: `docs/superpowers/specs/2026-12-11-mobile-companion-design.md`
- Plan index: `docs/superpowers/plans/2026-12-11-mobile-companion.md`
- Handoff & chain: `docs/superpowers/plans/2026-12-11-mobile-companion/handoff.md`, `docs/superpowers/plans/2026-12-11-mobile-companion/chain.md`
- Round 5 report & triage: `docs/superpowers/plans/2026-12-11-mobile-companion/reviews/round-5.md`, `docs/superpowers/plans/2026-12-11-mobile-companion/reviews/round-5-triage.md`
- Sections `01` through `10` under `docs/superpowers/plans/2026-12-11-mobile-companion/`.

## What to verify in Round 6

1. Verify every Round 5 finding holds cleanly and consistently:
   - B1: Mobile control (`sendPrompt` / `respondRequest` / `setConfig`) re-checks `isMobileSessionActive(mobileSessionId)` and records `associatedMobileSessionIds.add(mobileSessionId)` in one synchronous critical section right before invoking the driver; tests cover queued-control revocation, pre-mint startup revocation, and post-mint/pre-live `401`.
   - M1: Non-reentrant three-phase `resumeSession` boundary around `sessionQueue` (reserve inside queue -> async spawn outside queue -> revalidate inside queue on persist).
   - M2: Owner-removal tests split into reachable integration cases (ref committed before fence; in-flight start cancelled/re-checked on fence) plus a separate unit test exercising defensive settled-handle merge.
   - M3: Failed worktree (`enabled && !path && setupError`) rejects ALL agent launches (both CLI and SDK) in `session-lifecycle.ts`, and mobile `WorkspaceScreen` surfaces persisted `setupError` + **"Use Main Checkout"** (`MSG.TASK_DISABLE_FAILED_WORKTREE`).
   - m1, m2, m3: Packaged smoke test runs with `TASKFLOW_DEV=1` and `TASKFLOW_UI_URL` unset; preview cleanup uses `taskflow-cli devserver remove --pid <recorded-pid>`; `chain.md` chains `agent run ... && taskflow-cli session close`.
2. Report ONLY genuine remaining **Blockers**, **Majors**, or **Minors** against Taskflow `f2dcf667` with exact `file:line` evidence. If zero critical, blocking, or major findings remain, state clearly that the plan is ready for implementation.
