# Plan Review Request — Round 4 (TSK-11 Mobile companion and SDK sessions)

The owner asked to keep reviewing until no confirmed critical, blocking, or major findings remain. All 2 blockers, 6 majors, and 2 minors from Round 3 (`docs/superpowers/plans/2026-12-11-mobile-companion/reviews/round-3.md`, triaged in `round-3-triage.md`) were folded into the spec, plan index, and sections and committed at `eb6844a9`.

## Documents to review

- Spec: `docs/superpowers/specs/2026-12-11-mobile-companion-design.md`
- Plan index: `docs/superpowers/plans/2026-12-11-mobile-companion.md`
- Handoff & chain: `docs/superpowers/plans/2026-12-11-mobile-companion/handoff.md`, `docs/superpowers/plans/2026-12-11-mobile-companion/chain.md`
- Round 3 report & triage: `docs/superpowers/plans/2026-12-11-mobile-companion/reviews/round-3.md`, `docs/superpowers/plans/2026-12-11-mobile-companion/reviews/round-3-triage.md`
- Sections `01` through `10` under `docs/superpowers/plans/2026-12-11-mobile-companion/`.

## What to verify in Round 4

1. Verify every Round 3 finding holds cleanly and consistently across all documents:
   - B1: Direct `sendToClient` transcript delivery and `SDK_PENDING_REQUESTS_LIST` enforce active task/project owner visibility for mobile, and `moveSession` unsubscribes mobile subscribers when moving to `master` or another ineligible owner.
   - B2: Mandatory `sdk-agent` token revocation on pairing revocation across mobile launch, mobile resume, and mobile control (`prompt` / `respond-request` / `set-config`) of desktop-started sessions, tested with a `401` task-log check.
   - M1: In-flight launches register under `startingByOwner` in `drainOwnerSessionsForRemoval`, and desktop `handlers/project.ts` (`MSG.PROJECT_REMOVE`) uses it with race tests.
   - M2: `TaskWorktree.setupError` handles timeout, nonzero init exit, and creation error, cancelling pending auto-starts in both desktop `pending-task-starts.ts` and mobile New Task.
   - M3: Client advances `lastSequence` strictly on contiguous sequences (`=== lastSequence + 1`), forcing a fresh full snapshot on any gap or `SDK_SESSION_RESYNC`.
   - M4: Codex sets `approvalsReviewer: "user"` on `thread/start`, `thread/resume`, and `turn/start` for interactive Taskflow policies.
   - M5: ACP separates v1 (`session/prompt` response `stopReason`) and v2 (`state_update` with `state: "idle"`, optional `reason`) turn completion.
   - M6: Direct Electron packaging/dist/portable/publish scripts always rebuild `packages/mobile`, plus real packaged spawn & Windows quit verification.
   - m1 & m2: TUI `AppSettings` fixtures updated in S06/S10; Tailscale Serve target derived from `backendHttpOrigin(localPort)` for IPv4/IPv6 `[::1]`.
2. Report ONLY genuine remaining **Blockers**, **Majors**, or **Minors** against the real Taskflow codebase (`f2dcf667`) with exact `file:line` evidence and concrete fixes. If no blockers or majors remain, say so clearly.
