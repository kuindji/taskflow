# Plan review round 8: triage (the last round)

Resolved: R6-03, R6-04.

| ID | Verdict | Evidence | Fix |
|---|---|---|---|
| R7-01 | Confirmed | The tracker's silence sets `attention`, so a later hook `attention` isn't a working → attention change. | §7: the detector tracks hook status on its own (`hookStatusBySession`). Sequence test added. |
| R7-02 | Confirmed | Checking only the top route leaves Pair or Archived under the chat. | §6: `sessionOpenAction(stack, …)` → `none`/`reset` to `[Sidebar, Session]`. Stack tests added. |
| R7-03 | Confirmed | The boolean contract arrived a section late, and a once-only load goes stale. | §4 owns the boolean store change. The loader refreshes on every workspace open and on reconnect while one is open. Renamed `refreshArchived`. |
| R8-01 | Confirmed | `visibilitychange` wake only heartbeats; the status stays `connected` up to the 10 s deadline. | §1 T2: a long wake probes with `SYSTEM_INFO` (3 s) and shows `reconnecting` until it answers. §7 device check updated. |
| R8-02 | Confirmed | Requests are keyed by `requestId`. | §2: `openedRequestId`. §7: the alert carries `requestId`. §6: `requestToFocus`. |

Stopping here. Round 8 is the owner's ceiling (stop at 8–10 unless a confirmed P0/P1 remains). Round 8 had 0 blockers, and every major it raised is folded above. These last fixes have not been re-reviewed; each section's implementation review (chain.md) covers them.
