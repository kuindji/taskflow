# Final review triage (Section 11.5)

Reviewer: `gpt-6.2-sol` (codex exec, Mode B). The commits are interleaved with other sessions' work, so the input was `git diff b652f270^ 9e639a5a` limited to TSK-20's non-test files (141 files, 21k lines), framed as a feature correctness review of the joins between parts, with no web search. Verdict: changes required (3 major, 3 minor). Every finding below was checked against the code before it was accepted. Each fix began with a test that failed on the old code.

| # | Sev | Finding | Verdict | Fix |
|---|---|---|---|---|
| 1 | major | iOS: switching or removing the machine strands uploaded drafts on the backend. `teardown()` (and the inline copy in `remove()`) bumped the generation before `detach()`, so the gated transport rejected the drafts' `ATTACHMENT_DISCARD`. The S10 comment saying the discards still went out was wrong. | confirmed by trace and a failing controller test (`Received: []`) | b914f027: `detach()` runs first in both paths. A discard on a closed gate is still lost; the 24 h sweep covers it. |
| 2 | major | Desktop: removing a draft while its prompt is pending. The claim waits in the session queue and the discard does not, so the discard deletes the upload and the prompt fails with "Attachment not found". | confirmed (strip Remove was live while sending) | eff9258f: `ComposerAttachmentStrip` takes `locked={sending}`, which disables Remove and Retry while previews still open, as on mobile. |
| 3 | major | Desktop lightbox: a paused video whose URL expires fails on its next Range request and shows "unavailable" without another mint. | confirmed (one mint per showing) | eff9258f, narrowed in 2b02c07d: the first error of a video or audio in a showing mints once more and restores `currentTime`; a second error shows unavailable. Images are excluded because an image fetches its URL only once, so its error comes from the file. The first version also retried images, which broke two MediaActions tests ("can't decode keeps its menu"). The full test re-run caught it. |
| 4 | minor | Desktop cache: when a GET fails and the re-mint then fails offline, the failed URL stays `ready` and the image shows as broken, not as the placeholder. | confirmed | eff9258f: in that case the state becomes `unavailable("offline")` and still retries on reconnect. A plain scheduled refresh that fails offline still keeps the URL it shows. |
| 5 | minor | iOS viewer: opening a gallery leases every original, so a gallery of over ten 50 MiB images exceeds the 500 MiB cache while open. It returns to budget on close. | real, deferred | Bounded and temporary: leases are released on close. The fix is a windowed viewer that leases only the current page and its neighbours. That is a refactor of `MediaViewerSession`, not a review fix; it is left as a follow-up. |
| 6 | minor | Desktop: scheme-relative media links (`[x](//host/a.png)`) render as plain text because the link transform empties `//` before media classification. | confirmed | eff9258f: a `//` link goes through `classifyMarkdownMediaSource` and is kept (as `https:`) only when it is a media target. Other `//` links stay inert. |

## Re-check

`gpt-6.2-sol` checked b914f027 and eff9258f against the original report. Findings 2, 4 and 6 are resolved with nothing new. Two new issues came up, both confirmed and fixed in d75f39c9, each test-first:

| # | Sev | Finding | Fix |
|---|---|---|---|
| R1 | major | With teardown discards now going out (#1), a machine switch or remove during an iOS send discards the drafts that prompt submitted. The claim waits in the session queue and loses, so the result is "Attachment not found". A desktop composer unmounting mid-send has the same problem, because `dispose()` discarded every draft. | The drafts object has `submit(ids) → release`. While a send holds them, `dispose()` and `remove()` drop those drafts without discarding them. Mobile `sendComposer` and desktop `SdkComposer` submit before the prompt and release once it settles. If a send from a disposed set later fails, its uploads wait for the backend sweep. |
| R1′ | – | The re-check also confirmed the image regression from eff9258f that 2b02c07d had already fixed. | – |
| R3 | minor | The lightbox's saved playback position was shared across showings. If video A failed at 42 s and the user moved to video B during A's re-mint, B jumped to 42 s. | The position is stored with its showing and is restored only on that showing. |

Not re-reviewed after d75f39c9. The change is small, and it is covered by the new tests plus the full TSK-20 test re-run.

## Observations from the live checks (not review findings)

- Codex generated images render with an empty `alt` on desktop. This is cosmetic and accessibility-only. Left as is.
- The T3 preview browser's iframe download for Save image completed (c.png, 529 bytes). The response carries `Content-Disposition: attachment` and `application/octet-stream`.
