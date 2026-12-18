# Section 9 review triage (Sol, gpt-6.2-sol, 2026-12-18)

Reviewed commits b3d325e4, 97df20f1 (Mode B, diff file). Fixes in 26aae99e. Failing test first for every JS fix; Swift fixes compile-checked and simulator-checked.

| # | Finding | Verdict | Action |
|---|---|---|---|
| 1 | Video tapped, then image/dismiss/close before the mint resolves: stale `presentVideo` opens or fails over the pager | Confirmed (code trace: track only after `await videoUrl`) | Fixed: pending video request cancelled by any open/dismiss/close of its items; 4 tests. Native video dismissal by id not added: the player is modal full screen, so no second tap or chat exit can happen under it |
| 2 | UIKit refusing a presentation during a transition strands a lease | Not reproduced: long-press Share and replacement worked on the simulator; replacement is programmatic only (the viewer covers the chat) | None |
| 3 | Closing the pager doesn't cancel JS downloads; detached decode may read a released file | Minor: downloads are bounded (50 MiB) and their lease is released on arrival; a decode reading a deleted raster fails and is discarded | None |
| 4 | Pager Share exports the PNG raster of an SVG | Confirmed (plan: original kept for Share) | Fixed: `updateFile(id, index, uri, shareUri)`; both leases held until the viewer settles; Save still uses the PNG |
| 5 | Draft picker URI not retained by the viewer | Deferred to Section 10: drafts don't exist on mobile yet. Section 10 must keep a draft file until the viewer and any export release it | Handoff note |
| 6 | Embedded `![](clip.mp4)` plays inline, not via `presentVideo` | Declined: t3's `MediaVideoPlayer` plays inline with native controls and fullscreen; `presentVideo` is for video links | None |
| 7 | Animation byte budget estimated from the first frame | Confirmed (also flagged by the automated security note) | Fixed: running total of decoded bytes, poster fallback |
| 8 | Oversized placeholder loses Copy path / Copy link; pager can't say "too large" | First half confirmed | Fixed: long-pressable too-large placeholder with copy-only actions (`mediaActionsFor(item, tooLarge)`); pager reason not added (no native state for it) |
| 9 | Closed galleries leave queued SVG raster jobs | Minor: jobs finish in ms; only a stalled host costs its 10 s timeout | None |
| 10 | Same image in two messages: animation may start from the other thumbnail | Cosmetic | None |
| 11 | Link-only test calls `session.open` directly | Minor: Section 8's route tests cover the press path; the simulator check covered the full path | None |

Found on the simulator (not by Sol): Share named files after their cache key (`o1-b2c…`). Fixed in 26aae99e: `namedShareFile` hard-links (copy fallback) the file under its display name in a temp dir deleted when the sheet completes.
