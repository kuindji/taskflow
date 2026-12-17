# Final review triage (Stage 3, base 8569cecd)

`reviews/final-review.md`, `gpt-6.2-sol`, one round. It found 3 P2s, all confirmed and fixed. The fixes are covered by unit tests; there was no second final round.

| # | Sev | Finding | Verdict | Fix |
|---|---|---|---|---|
| 1 | P2 | Back or swipe-back during a pending pair exchange: a later success still switches machines and resets the shown machine's drafts and routes | **Confirmed** (`PairRoute`'s `beforeRemove` cleared only the link) | New `controller.cancelPair()` bumps the pairing intent when a pairing is in flight, so the reply doesn't switch (a reply that arrives after it is signed out, as with a switch). `PairRoute` calls it on `beforeRemove`. 2 controller tests |
| 2 | P2 | A chat's first reconnect sends `SDK_SESSION_SUBSCRIBE` twice: the store's own reconnect handler, then `SessionScreen`'s `subscribeLive` | **Confirmed** | `SdkSubscribeOptions.resyncOnReconnect` (session-ui, default true, so the desktop is unchanged). Mobile subscribes with `false`, and the session hold owns one reconnect handler per session however many views show it (it was one per mounted view). "Try again" goes through `subscribeLive` too. Store test added |
| 3 | P2 | An interrupted CLI session (backend restarted, PTY gone) is shown as "Running in a terminal" | **Confirmed** | `cliCardText` (`sidebar-model.ts`): interrupted → "Stopped" and a pointer to resume it on the Mac (mobile can't resume CLI sessions); resuming → "Resuming on <machine>"; live unchanged. 3 tests |

Gates after the fixes: mobile 266 tests, session-ui store tests (component tests pass from the repo root, one file at a time), workspace typecheck, oxlint, `bun fmt`.

## Round 2

| # | Sev | Finding | Verdict | Fix |
|---|---|---|---|---|
| 1 | P2 | A New Task retry after a backend restart (or after more than 10 min) creates a second task: the `createId` dedupe is in memory | **Confirmed, deferred.** This is Section 2's design ("idempotent per pairing, 10 min"). Persisting the request-to-task mapping is a backend change, listed in the handoff's follow-ups for the owner | |
| 2 | P2 | A socket that drops during the first data load reopens through the `!loaded` gate branch, which skips the reconnect handlers: a chat opened meanwhile stays "connection lost" | **Confirmed** | `runGate(l, reopened)`: a reopen runs the registered handlers even before the first load has finished. 2 tests |
| 3 | P2 | iPad Split View: a chat opened at compact width stays pushed over `HomeSplit` when the window widens past 700 pt | **Confirmed** (by reading the code; agent-device can't resize Split View) | `SessionRoute` watches the width. At regular width it posts a `workspaceTarget` (workspace, session tab, request) and pops to the split, which selects them. An owner check (Split View resize) |
| 4 | P3 | Back during the pairing's save keeps machine A on screen, but the saved `lastUsedId` makes B the startup machine | **Confirmed** | A cancelled pairing that is already saved restores `lastUsedId` and writes the list again. Test added |

## Round 3

| # | Sev | Finding | Verdict | Fix |
|---|---|---|---|---|
| 1 | P2 | `createId` dedupe lost on backend restart (repeat of round 2 #1) | **Deferred**, as in round 2 | |
| 2 | P2 | A first pairing cancelled during its save: restoring `lastUsedId` to null isn't enough, startup falls back to the only saved machine | **Confirmed** | A pairing cancelled after its save is undone the way a failed save is: the entry is removed (or a re-paired machine restored), the token signed out, and `lastUsedId` restored unless a switch changed it meanwhile. The round 2 test now expects the rollback, plus a first-pairing test |

## Round 4 (last: only a known deferred P2 and minor findings remain)

| # | Sev | Finding | Verdict | Fix |
|---|---|---|---|---|
| 1 | P2 | During an in-place `SDK_SESSION_RESYNC` (backpressure), Force stop can still show for the old turn and the session-wide interrupt can stop a newer one | **Confirmed, deferred.** This is Section 6's known gap ("the interrupt request names no turn… the real fix is the backend taking an expected turn id"). The store's in-place resync isn't observable without a session-ui API change. Kept in the handoff's follow-ups | |
| 2 | P3 | A definitive `TASK_CREATE` rejection (project deleted) locks the New Task draft with only a retry | **Confirmed, deferred** (needs the launch flow to tell definitive rejections from lost replies). Follow-up | |
| 3 | P3 | Links in Markdown tables don't open | **Confirmed, and wider than reported:** the renderer never opens a URL itself. Every link tap (text, tables, quotes) only fires `onLinkPress`, which we didn't handle, so no link opened | `ThemedMarkdown` passes a stable `onLinkPress` that opens http/https links (`webLinkUrl`, `lib/web-link.ts`, tested). Other schemes, `taskflow://` included, stay inert |
| 4 | P3 | The sidebar's Try again (and pull to refresh after a failed load) reloads data but not the machine's theme | **Confirmed** | `useConnection().reloadData()` runs the connect-time load (data, theme id, theme records); the sidebar uses it for both |

The final review stops here: no confirmed major remains apart from the deferred ones above.
