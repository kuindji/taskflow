# Plan Review Request — Round 2 (TSK-11 Mobile companion and SDK sessions)

This is **Round 2** of the plan review. All 4 blockers, 10 majors, and 3 minors from Round 1 (`docs/superpowers/plans/2026-12-11-mobile-companion/reviews/round-1.md`, triaged in `round-1-triage.md`) have been folded into the spec and section files.

## Documents to review

- Spec: `docs/superpowers/specs/2026-12-11-mobile-companion-design.md`
- Plan index: `docs/superpowers/plans/2026-12-11-mobile-companion.md`
- Handoff & chain: `docs/superpowers/plans/2026-12-11-mobile-companion/handoff.md`, `docs/superpowers/plans/2026-12-11-mobile-companion/chain.md`
- Round 1 report & triage: `docs/superpowers/plans/2026-12-11-mobile-companion/reviews/round-1.md`, `docs/superpowers/plans/2026-12-11-mobile-companion/reviews/round-1-triage.md`
- Sections `01` through `10` under `docs/superpowers/plans/2026-12-11-mobile-companion/`.

## What to verify in Round 2

1. Verify every Round 1 blocker, major, and minor is actually resolved cleanly and consistently across the spec, plan index, and all 10 section files (check for any remaining contradiction between spec and sections or between sections!).
2. Verify no new blockers or majors were introduced by the Round 1 edits against the real Taskflow codebase (`f2dcf667`), paying special attention to:
   - Mobile principal HTTP/WS allowlists & `ws/server.ts` / `api/router.ts` / `ws/router.ts` wiring.
   - Tailscale provisional probe authority, exact `host:port` authority matching, cookie CSRF & revocation.
   - `TaskStore` flat `.sdk.jsonl` filename parser (`parseSessionHistoryFile`) & `repairMovedSessions` / `sweepOrphanSessionLogs` / `sessionQueue`.
   - `session-lifecycle.ts` `stopSession`, `createSession` return shape `{ sessionId, mode }`, resume mode, and pending worktree rejection.
   - Claude / Codex / ACP driver contracts and fixtures.
   - Desktop UI, TUI `SessionController`, `@taskflow/session-ui`, `packages/mobile`, and Electron packaging/release scripts.

## Output format

1. Brief verification status for Round 1 findings (which hold, any that still have gaps).
2. Any remaining **Blockers**, **Majors**, or **Minors**, with exact `file:line` references in both the plan/spec and the real Taskflow codebase, why it fails, and the concrete fix.
