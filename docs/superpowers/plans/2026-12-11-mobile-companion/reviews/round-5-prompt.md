# Plan Review Request — Round 5 (TSK-11 Mobile companion and SDK sessions)

All 2 blockers, 5 majors, and 3 minors from Round 4 (`docs/superpowers/plans/2026-12-11-mobile-companion/reviews/round-4.md`, triaged in `round-4-triage.md`) plus two owner additions (Section 08 Task 0 Mobile UI HTML preview owner gate over loopback, and chaining sessions on Antigravity Neon `gemini-4-neon-high` in `chain.md`) have been folded into the working copies of the spec, plan index, handoff, chain, and sections.

## Documents to review

- Spec: `docs/superpowers/specs/2026-12-11-mobile-companion-design.md`
- Plan index: `docs/superpowers/plans/2026-12-11-mobile-companion.md`
- Handoff & chain: `docs/superpowers/plans/2026-12-11-mobile-companion/handoff.md`, `docs/superpowers/plans/2026-12-11-mobile-companion/chain.md`
- Round 4 report & triage: `docs/superpowers/plans/2026-12-11-mobile-companion/reviews/round-4.md`, `docs/superpowers/plans/2026-12-11-mobile-companion/reviews/round-4-triage.md`
- Sections `01` through `10` under `docs/superpowers/plans/2026-12-11-mobile-companion/`.

## What to verify in Round 5

1. Verify every Round 4 finding holds cleanly and consistently across all documents:
   - B1: Inside-`sessionQueue` mobile owner re-check before applying queued mutations (`renameSession`, `closeClientSession`, `resumeSession`) and before returning async transcript/history/detail payloads, with move-during-request regression test.
   - B2: `associatedMobileSessionIds` recorded before async launch/resume, atomic pairing re-check at `sdk-agent` token issuance, and revocation sweep covering both live and starting sessions, tested with `401` task-log checks across launch, resume, desktop-to-mobile control, and mid-startup revocation.
   - M1: `drainOwnerSessionsForRemoval` cancels/awaits `startingByOwner` handles AND merges any settled `sessionId`s into the post-settle `stopSession` set, tested with a launch that settles after the initial removal snapshot.
   - M2: `closeClientSession` (`MSG.SESSION_CLOSE`) explicitly wired to `await stopSession(sessionId)` and tested through the RPC.
   - M3: All four worktree states (disabled, pending, ready, failed) specified cleanly across backend, desktop (`Workspace.tsx`, `pending-task-starts.ts`, `resumePendingWorktrees`), and mobile, with dedicated `MSG.TASK_DISABLE_FAILED_WORKTREE` fallback.
   - M4: ACP v2 arms foreground state tracking before `session/prompt`, handling `state_update { state: "idle", stopReason? }` arriving either before or after prompt acknowledgment.
   - M5: Real packaged Electron spawn serving `/mobile/` across macOS, Windows, and Linux plus real Windows packaged quit test verifying exit via `POST /api/system/shutdown` before kill fallback.
   - m1, m2, m3 & owner additions: index Review Focus contiguous sequence rule, loopback host wording, `NewTaskDialog.start-with.test.tsx` fixture, Section 08 Task 0 loopback Mobile UI preview gate, and Neon chain command in `chain.md`.
2. Report ONLY genuine remaining **Blockers**, **Majors**, or **Minors** against Taskflow `f2dcf667` with exact `file:line` evidence. If zero blockers and zero majors remain, state clearly that the plan is ready for implementation.
