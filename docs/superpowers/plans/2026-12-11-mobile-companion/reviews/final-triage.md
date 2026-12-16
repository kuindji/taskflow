# Final full-range review triage (Sol `gpt-6.2-sol`, base `42c3cd18^`, 2026-12-16)

Review: `final-review.md`. 1 P1 + 4 P2. Each checked against the code.

| # | Sev | Finding | Verdict | Action |
|---|---|---|---|---|
| 1 | P1 | Backend shutdown (any Tailscale deactivation) closes phones with 4401; the PWA treats 4401 as revocation and erases a still-valid token, forcing a re-pair. | Confirmed (`onDeactivated` -> `disconnectAllMobileSessions()` -> 4401; same for dispatch-time `!isMobileEnabled()`). Also found: the reconnect probe treats 403 as revoked, and during the restart window before Tailscale reconciles the backend answers 403 (Host not active). | **Fixed.** New `WS_CLOSE_SERVICE_RESTART = 1012`. `disconnectAllMobileSessions("revoked" \| "unavailable")`: revoke-all keeps 4401, Tailscale deactivation uses 1012. Dispatch checks split pairing validity (4401) from access availability (1012, `MobileAccessUnavailableError`, `isMobileAccessAvailable`). The PWA treats only 401 / `authenticated:false` as revoked. Tests: `auth.mobile.test.ts` dispatch-time test, `mobile-client.test.ts` "a service-restart close or a 403 probe keeps the token and reconnects". |
| 2 | P2 | A mobile `SESSION_CREATE` retry after a disconnect mid-start can create a second session. | Confirmed by reading `launchOrReconcileSdkSession` (list-then-create, no idempotency key). Narrow: needs a disconnect during driver start and a retry before publication; the extra session can be closed. | **Deferred** (owner follow-up): needs a client launch id on `SessionCreatePayload` and a backend in-flight/completed result map. |
| 3 | P2 | MobileGitSheet Refresh drops reviewed patches, so a file re-staged with different contents after review commits without the preflight noticing. | Confirmed (`refreshStatus` cleared both maps). | **Fixed.** Refresh keeps reviews of files still listed on the same side. Test: `MobileGitSheet.test.tsx` "... even after Refresh". |
| 4 | P2 | TUI shows a failed worktree as `initializing` and has no way to call `TASK_DISABLE_FAILED_WORKTREE`, while launches are rejected. | Confirmed by reading (TUI never reads `setupError`). TUI feature gap, outside the Section 1–10 plan. | **Deferred** (owner follow-up): show `setupError` in TUI task detail and add the main-checkout recovery action. |
| 5 | P2 | Mobile never evicts closed sessions' transcripts/drafts from `useSdkSessionStore`. | Confirmed (desktop calls `forgetSession` on `SESSION_EXITED`; mobile did not). | **Fixed.** `lib/sdk-session-cache.ts`: `forgetExitedSdkSession` on `SESSION_EXITED` (list-based pruning removed in round 2). Test: `sdk-session-cache.test.ts`. |

## Round 2 (base `5e558680`, `final-review-2.md`)

Two P2 regressions in the round-1 fixes, both confirmed and fixed. No P0/P1.

| # | Sev | Finding | Verdict | Action |
|---|---|---|---|---|
| 1 | P2 | Reconnect pruning can delete a live session's draft when a reconnect list briefly omits it (e.g. a move between task and project). | Confirmed by reading; pruning could also dispose the runtime of a session still on screen. | **Fixed** by dropping list-based pruning; only `SESSION_EXITED` evicts. Sessions that exit while the phone is offline stay cached until the PWA reloads (bounded, accepted). |
| 2 | P2 | Refresh now keeps reviews, so the sheet's own Stage all on a partially staged file makes Commit Staged fail as an "external edit". | Confirmed (test reproduced it). | **Fixed**: successful in-sheet stage/unstage forgets reviews for the paths it touched (all for Stage all / Unstage all). Test: `MobileGitSheet.test.tsx` "staging from the sheet itself never trips the external-edit preflight". |

Review loop stopped here: round 2 found only P2 regressions in the fix itself, both fixed with tests.
