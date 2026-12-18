# Section 4b review triage

Sol (`gpt-6.2-sol`, prompted review of af6d1b9c, 388a04bb, 1743bf15 via a diff file, no web search). No blockers. Each accepted fix starts from a test that failed on the reviewed code (Opus subagent, checked by me).

| # | Finding | Verdict | Action |
|---|---|---|---|
| M1 | A failed `ATTACHMENT_DISCARD` is forgotten; abandoned uploads can fill the 20-slot pending quota until the 24 h sweep | Confirmed | Fixed: module-level retry queue per transport + session, retried on `onReconnect` (also after dispose), no timers |
| M2 | `clear()` after a send also drops drafts added while the send was pending | Confirmed | Fixed: `clear(sentAttachmentIds)` forgets only the sent ready drafts |
| M3 | A pending `mintFresh` resolves after dispose (old origin's URL) | Confirmed | Fixed: pending fresh callers reject on dispose/unsupported; late answers ignored |
| M4 | A recovery mint failing offline after the second load error revived the entry on reconnect | Confirmed | Fixed: terminal after the second error; waiters reject at once |
| M5 | `mintFresh` doesn't share the per-resource request | Declined | The plan defines `mintFresh` as always requesting (viewer/Save need a fresh URL, possibly `download`); one extra request on open is fine |
| M6 | Media-fragment (`#t=30`) dropped from gallery items | Declined | Playback offsets are out of scope; the fragment is still not sent to the backend |
| m1 | An unsupported answer released a queued request before marking the cache unsupported | Confirmed | Fixed: classified before the slot is freed |
| m2 | Remount after an offline refresh retried before reconnect; released queued retains still minted | Confirmed | Fixed: `schedule` waits for reconnect; unretained queued jobs are skipped |
| m3 | `add()` after `dispose()` reserved an upload | Confirmed | Fixed: refused with "Attachments are closed" |
| m4 | `![](< leading.png>)` loses its leading space | Declined | The shared classifier trims destinations by design; leading-space file names are negligible |

Note for Sections 8–10: the shared `mediaMimeType`/`mediaKindFromUrl`/`classifyMarkdownMediaSource` use `new URL(...).pathname`; Sol's probe found Expo's URL handles it, but confirm on device.
