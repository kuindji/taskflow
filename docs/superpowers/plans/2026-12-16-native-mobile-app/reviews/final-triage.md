# Final review triage (Stage 3, base 8569cecd)

`reviews/final-review.md`, `gpt-6.2-sol`, one round. It found 3 P2s, all confirmed and fixed. The fixes are covered by unit tests; there was no second final round.

| # | Sev | Finding | Verdict | Fix |
|---|---|---|---|---|
| 1 | P2 | Back or swipe-back during a pending pair exchange: a later success still switches machines and resets the shown machine's drafts and routes | **Confirmed** (`PairRoute`'s `beforeRemove` cleared only the link) | New `controller.cancelPair()` bumps the pairing intent when a pairing is in flight, so the reply doesn't switch (a reply that arrives after it is signed out, as with a switch). `PairRoute` calls it on `beforeRemove`. 2 controller tests |
| 2 | P2 | A chat's first reconnect sends `SDK_SESSION_SUBSCRIBE` twice: the store's own reconnect handler, then `SessionScreen`'s `subscribeLive` | **Confirmed** | `SdkSubscribeOptions.resyncOnReconnect` (session-ui, default true, so the desktop is unchanged). Mobile subscribes with `false`, and the session hold owns one reconnect handler per session however many views show it (it was one per mounted view). "Try again" goes through `subscribeLive` too. Store test added |
| 3 | P2 | An interrupted CLI session (backend restarted, PTY gone) is shown as "Running in a terminal" | **Confirmed** | `cliCardText` (`sidebar-model.ts`): interrupted → "Stopped" and a pointer to resume it on the Mac (mobile can't resume CLI sessions); resuming → "Resuming on <machine>"; live unchanged. 3 tests |

Gates after the fixes: mobile 266 tests, session-ui store tests (component tests pass from the repo root, one file at a time), workspace typecheck, oxlint, `bun fmt`.
