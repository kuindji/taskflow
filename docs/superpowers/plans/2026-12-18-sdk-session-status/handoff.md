# TSK-22 handoff (state file)

## Status

- Plan written 2026-12-18. Sol plan review: R1 (3 P1, 5 P2, 2 P3) folded in. R2 (5 P1, 4 P2, 1 P3) led to a simpler contract: the wire status vocabulary stays the same, `input` is derived on the client from pending counts, and visits target an opaque unseen-outcome id. R3: the earlier blockers are resolved; 1 P1 (desktop backend-id rekey) was removed by dropping the ownership check; P2s folded in; the P3 stale-list ordering is accepted as a known limitation (`02-desktop.md`). R4 found no P1s. Its P2s and P3s are folded in: moves of closing sessions are rejected, visits are gated on view readiness, `sent` keys are evicted on clear, and mixed-version fixtures are added. Recovery after a failed nested owner drain is an accepted known limitation (`01-backend.md`). The plan is ready for implementation.
- Section 1 (backend) is implemented in `ccf1f2c9`, plan commit `e57ad7a5`. The backend suite passes (2097 tests). Its Sol review is in progress in the orchestrating thread, which applies any fixes.
- Sections 2 (desktop) and 3 (mobile) are running in parallel T3 threads on this worktree.
- Section 2 (desktop) is DONE: `e79c4f05` (input status, null clears, outcomes in the store), `ab32f85c` (visit sender) and `63b38e0c` (Sol review fixes). Sol review (gpt-6.2-sol, Mode B over the two feature commits): 0 P1, 2 P2, 3 P3. Fixed: a list now clears SDK sessions known only from a live event; the browser-mode focus fallback follows focus/blur, not only visibility; `getTaskStatus` counts the right split pane. Not fixed: see "Section 2 facts".

## Next step

- Section 3 → `03-mobile.md`.
- Section 4 (`04-verify.md`) runs after both are done.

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

## Section 1 facts (for Sections 2 and 3)

- The wire contract is exactly the one in `01-backend.md`. On the manager side, the public API is `getUnseenOutcomeId`, `getUnseenOutcomes(principal)`, `publishCurrentStatus(id, "all" | {clientId})` and `visit(id, outcome, ctx)`. `visit` replies `{ ok: true }` and then sends the requester a `SESSION_STATUS` and an `SDK_PENDING_REQUESTS_CHANGED` snapshot.
- `@taskflow/shared` exports `displaySessionStatus`, `aggregateDisplayStatus` and `DisplaySessionStatus` (`packages/shared/src/utils/display-status.ts`).
- A status broadcast for an SDK session is suppressed until the session is published, and while it is closing or closed. Pending-count broadcasts are not gated on publication; they are suppressed only while closing.

## Section 2 facts (for Section 4)

- Visit sender: `packages/ui/src/stores/sdk-session-visits.ts`, wired from `initSessionSubscriptions`. `SdkSessionPane` registers only while the tab is live and the session-ui `connectionState` is `"ready"`. Focus comes from `window.taskflow.onWindowFocusChanged` (Electron), or from window focus/blur plus `visibilitychange` in browser dev mode. Dialogs block visits through `overlayRects()`.
- Deviation from the plan: a rejected visit keeps its `sent` key (the plan says it is removed). It is retried only at the next `onBackendReady`, which is what the plan's own test asks for ("not on ordinary store changes").
- `sent` keys for a session are dropped whenever its outcome in the store clears or changes, so a stale list that brings an outcome back is visited again.
- `getTaskStatus` and the sidebar project dot now use `aggregateDisplayStatus`, so attention outranks working (before, `getTaskStatus` put working first). `getTaskStatus` has no UI caller.
- Known, not fixed (Sol P2, pre-existing): session-to-backend ownership (`noteSessionBackend`) is not migrated on backend rekey, so a status or outcome noted under a provisional backend id can outlive the canonical backend's reset. `sessionStatus` already behaved this way before Section 2. Outcomes follow the same ownership.
- Known, not fixed (Sol P3): `onBackendReady` can resend a visit that is still in flight from the bootstrap list. It is harmless, because a visit is idempotent and the backend answers with a snapshot.
- Tests (each file on its own): `sdk-session-visits.test.ts` 11, `session-sync.sdk.test.ts` 11, `session-subscriptions.test.ts` 3, `SdkSessionPane.test.tsx` 17, `TabItem.test.tsx` 2, plus `session-sync.test.ts` 10 and `session-sync.backend.test.ts` 7 unchanged and passing. UI typecheck and scoped oxlint are clean.
