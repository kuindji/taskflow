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
