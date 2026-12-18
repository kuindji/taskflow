# TSK-22 handoff (state file)

## Status

- Plan written 2026-12-18. Sol plan review: R1 (3 P1, 5 P2, 2 P3) folded in. R2 (5 P1, 4 P2, 1 P3) led to a simpler contract: the wire status vocabulary stays the same, `input` is derived on the client from pending counts, and visits target an opaque unseen-outcome id. R3: the earlier blockers are resolved; 1 P1 (desktop backend-id rekey) was removed by dropping the ownership check; P2s folded in; the P3 stale-list ordering is accepted as a known limitation (`02-desktop.md`). R4 found no P1s. Its P2s and P3s are folded in: moves of closing sessions are rejected, visits are gated on view readiness, `sent` keys are evicted on clear, and mixed-version fixtures are added. Recovery after a failed nested owner drain is an accepted known limitation (`01-backend.md`). The plan is ready for implementation.
- Sections done: none.

## Next step

Implement Section 1 (`01-backend.md`).

## Owner decision (verbatim, 2026-12-18)

"Keep cli versions as is. For sdk, I would separate 'user input' and keep everything else as attention (internally, you can have t3code statuses). 'User input' persists until input. Attention resets on focus."

## Why (investigation summary)

- **Before this change:** SDK `attention` stuck forever. `getGlobalSessionStatus` returned `attention` for any session with turns, even after a resume, and only a new turn cleared it. Approvals, questions and finished turns all showed the same amber dot. CLI `attention` (3 s quiet output) cleared on focus via `setActiveTab` and window focus.
- **t3code (main 9fee7d71, 906 commits past the pinned 8f52da1d):** `resolveThreadStatusPill` in `apps/web/src/components/Sidebar.logic.ts` checks, in order: Pending Approval, Awaiting Input, Connecting, Working, Failed, Plan Ready, Completed. Completed and Failed are "unseen": the run's `completedAt` is later than the server-held `lastVisitedAt`. A thread counts as visited while it is open in a visible, focused window (`client-runtime/src/state/threadVisits.ts`). Pending states are never cleared by viewing.
- **Mapping chosen:** a pending request shows as `input`, derived on the client: an SDK session with pending > 0. An active turn shows as `working`. An unseen completion or error shows as `attention`, carrying a UUID outcome id. Anything else has no status. An interrupted turn doesn't raise attention, matching t3code. The "seen" state lives in memory on the backend; a resumed session starts seen. The wire `SessionStatus` vocabulary doesn't change, apart from `null`, so older clients keep working.

## Facts for implementers

- Dev backend sandbox, t3code clone and test quirks: see `../2026-12-16-native-mobile-app/handoff.md` "Facts for the next step". Run UI tests one file at a time.
- Shared worktree: other T3 threads work here too (TSK-15/16/17/18/19/20/21). Stage your own files by path, scope `bun fmt`, and don't fix their failing files.
- The TUI shows SDK sessions only as placeholder tabs. It needs no change.
- `lastSequence` restarts per generation, which is why outcomes are identified by a UUID rather than a sequence watermark.
