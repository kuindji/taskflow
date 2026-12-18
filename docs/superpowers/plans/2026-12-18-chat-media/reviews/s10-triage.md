# Section 10 review triage (Sol, gpt-6.2-sol, 2026-12-18)

Reviewed: b5195d69 (Mode B, diff file of the commit, feature correctness framing). Fixes: 6334e37e.

| # | Sev | Finding | Verdict | Fix / reason |
|---|---|---|---|---|
| 1 | Major | Send can go out without photos while the picker is still exporting; a second picker can open | Confirmed (Composer `attach` began preparing only after the picker resolved) | `attachPhotos` in `composer-state.ts`: preparing held from before launch through the whole batch, re-entry guard. Tests: "preparing holds from before the picker opens…", "a second press while a batch runs does nothing" |
| 2 | Major | Remove during an in-flight send discards a submitted attachment; two presses from one render both send | Confirmed | Strip `locked={sending}` disables remove/retry; `send` checks the live `sessionUi.isSending`. Test: "isSending reads the live sending flag" (strip lock has no RN renderer test) |
| 3 | Major | Machine switch closes the transport before drafts send their discards, stranding pending uploads (20 per session) on the old backend | Confirmed (teardown: detach → close → resetStores) | `attachmentDrafts.disposeAll()` first in the `attach` cleanup, which runs before `client.close()`; `detach` runs only on teardown/remove/dispose. Test: disposeAll sends discards synchronously |
| 4 | Major | Drafts of a session that exited stay forever | Confirmed | Registry `disposeSession`; `forgetExitedSdkSession` returns the exited id; app-connection disposes by `makeSdkSessionKey`. Tests in registry + `sdk-session-cache.test.ts` |
| 5 | Minor | An oversized HEIC whose JPEG is small skips the 2048 px cap | Confirmed | Oversize is decided on the original pick's bytes; the first render is at `downscaledSize`. Test: 5000×4000 6 MiB HEIC → 2048×1638. "Opaque PNG → JPEG" part declined: no alpha detection on the phone; PNG stays PNG, JPEG fallback when still too large |
| 6 | Minor | A ready upload swept by the 24 h server sweep stays Ready with no Retry | Declined | Needs a draft left ready for 24 h in a running app; the send error names it and Remove + re-pick recovers |
| 7 | Minor | Tests bypass the mounted composer and connection paths | Partly | Logic moved into tested `attachPhotos`; mobile has no RN renderer, so no mounted-component test |

Simulator after the fixes: one sample photo, empty text, Send → user turn shows the image, Claude replied about it.
