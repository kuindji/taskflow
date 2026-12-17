# Section 6 review triage

## Round 1 (s6-review-1.md, base 4f552e4e) — all 8 confirmed, fixed

| # | Finding | Verdict | Fix |
|---|---|---|---|
| P1 | KeyboardAvoidingView has no offset under the nav bar | Confirmed: RN compares the parent-relative frame with the keyboard's screen Y | `KeyboardAvoider` measures the container in window coords (`keyboardOverlap`, tested) |
| P1 | Approval detail clipped to 4 lines, "Show more" only over 160 chars | Confirmed | `detailMayClip` (conservative line estimate, tested) |
| P2 | Question drafts lost when the virtualized row remounts | Confirmed | Session-scoped zustand `session-ui-store`, pruned when a request resolves |
| P2 | scrollToIndex bottom-aligns tall cards | Confirmed (LegendList default) | `viewPosition: 0` |
| P2 | Focus lookup ignores plan rows with a linked approval | Confirmed | `rowIndexForRequest` (tested) used by focus and scrollToRequest |
| P2 | ANSI extended-colour / colon sequences | Confirmed | Extended groups skipped whole, `:` accepted in CSI parameters (tested) |
| P3 | Manual work-group expansion lost on remount | Confirmed | Stored in `session-ui-store` keyed by row id |
| P3 | "Reconnecting…" ignores the socket status | Confirmed | `useSocketStatus` hook (also used by SidebarScreen) |

## Round 2 (s6-review-2.md) — all 5 confirmed, fixed

| # | Finding | Fix |
|---|---|---|
| P2 | `detailMayClip` is an estimate; large text can clip below the 4-line guess | Clamp only when the button is offered; otherwise render the full detail (an estimator miss can't hide text). Estimator also splits on every terminator and counts wide chars (security note) |
| P2 | Failed first subscription stays on "Starting" | `resolveSessionView` returns chat for `connectionState: "error"`; the banner has "Try again" (re-subscribes) |
| P2 | Remounted composer re-enables Send mid-flight | `sending` lives in `session-ui-store` |
| P2 | Plan feedback lost on row recycling | PlanCard uses `denyReasons` in `session-ui-store` |
| P3 | CommandOutput counts only LF/CRLF | split on `\r\n\|\r\|\n`, same as `parseAnsi` |

## Round 3 (s6-review-3.md) — all 5 confirmed, fixed

| # | Finding | Fix |
|---|---|---|
| P1 | A failed soft interrupt resets to Interrupt, so Force stop is unreachable | Confirmed (the desktop composer keeps its interrupt state regardless of the RPC result). Keep the stop state and show the error; a failed Force stop still re-arms |
| P2 | Remote markdown images load when a chat opens | `resolveImageSource` answers an empty source: placeholder, URL never requested. Images stay blocked this section (no tap-to-load); noted in the handoff |
| P2 | Linked plan approval hides its scope | Extracted `ApprovalScope` (command, path, detail with expand, truncation warning), used by `ApprovalCard` and `PlanCard` |
| P2 | Send error lost when the composer unmounts mid-send | `composerError` lives in `session-ui-store` |
| P3 | `ESC ( B` leaves a literal `B` | nF escapes (intermediates + final byte) consumed whole |

## Round 4 (s6-review-4.md) — 6 P2, all confirmed, fixed

| # | Finding | Fix |
|---|---|---|
| P2 | iPad: an unstored fallback tab moves when another session needs attention, unmounting the chat | `HomeSplit` pins the shown tab with `select-tab` (an effect), so the fallback is chosen once |
| P2 | Force stop progress reset on a tab switch | `stop` state lives in `session-ui-store` (timestamp survives remount) |
| P2 | Request submit state (in flight + errors) lost on a tab switch | `submit` lives in `session-ui-store`; the controller writes through `sessionUi.updateSubmit` |
| P2 | Sheet dismissal while launching | `onRequestClose` ignores the request while `creating` (RN blocks swipe dismissal unless `allowSwipeDismissal`, so this mostly guards Android back; harmless) |
| P2 | Keyboard frame `screenY: 0` (cross-fade) | Ignored in `KeyboardAvoider` |
| P2 | CLI card always says "terminal" | `cliActivityLabel` shows working / idle / your turn / needs approval |

## Round 5 (s6-review-5.md) — 4 P2 + 2 P3, all confirmed, fixed

| # | Finding | Fix |
|---|---|---|
| P2 | Stale Force stop after a remount (interrupt RPC names no turn) | Stop control disabled until the session's `connectionState` is `ready` |
| P2 | Launch reply uses a stale layout callback | `NewSessionSheet` calls the latest `onCreated` through a ref |
| P2 | No retry when loading older history fails | Header shows "Couldn't load older messages" + Try again; pagination stays automatic |
| P2 | Floating iPad keyboard shrinks the chat | `keyboardOverlap` ignores a keyboard beside the container (x ranges don't intersect) |
| P3 | Answer drafts survive a machine switch | `sessionUi.clearAll()` in `resetStores` |
| P3 | Work-log commands/paths clipped to 2 lines | Expanded rows show the full text (selectable) |

## Round 6 (s6-review-6.md) — 1 P2, confirmed, fixed

| # | Finding | Fix |
|---|---|---|
| P2 | The `ready` check doesn't cover a delta resync after a remount, so Force stop can target a newer turn | `synced` flag in `session-ui-store`: set false when the live subscribe starts, true when it settles; the stop control needs `ready && synced` |

## Round 7 (s6-review-7.md) — 2 P2: 1 fixed, 1 rejected

| # | Finding | Verdict |
|---|---|---|
| P2 | A reconnect resync leaves `synced` true, so Force stop can hit a newer turn | Confirmed. The screen re-subscribes through `subscribeLive` on `transport.onReconnect` (replacing the store's own handler), so the flag drops until the sync settles |
| P2 | Kimi's plan review arrives as a `user_input` question whose Approve ignores a truncated plan | Rejected as not fixable on the client: the request carries no plan item reference (only `SdkPendingApprovalRequest.planItemId` exists), and the desktop card has the same behaviour. Recorded in the handoff as a known gap |

## Round 8 (s6-review-8.md) — 3 P2, ceiling reached, no P0/P1: 2 fixed (not re-reviewed), 1 deferred

| # | Finding | Verdict |
|---|---|---|
| P2 | A superseded subscribe's `finally` re-enables Stop; server-triggered resyncs bypass the flag | Superseded case confirmed, fixed (only the latest `subscribeLive` marks synced). Server-triggered resyncs without a reconnect remain: the store exposes no sync signal, and the real fix is the backend naming the turn in the interrupt request |
| P2 | Retried launch selects a session before its pill exists; `prune` can drop the selection | Plausible, deferred: needs a pending-launch target in `HomeSplit` (lost reply + retry + a sidebar update in between). Recorded in the handoff |
| P2 | A floating keyboard near the top of the pane collapses the chat | Confirmed, fixed: only a docked keyboard (bottom at the screen's bottom) reserves space |
