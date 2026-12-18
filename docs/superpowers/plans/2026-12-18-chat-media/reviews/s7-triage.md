# Section 7 review triage (Sol, gpt-6.2-sol)

Commit reviewed: fd6a7da7 (diff file, Mode B). Report: 1 major, 4 minor.

| # | Sev | Finding | Verdict | Fix |
|---|---|---|---|---|
| 1 | M | Enter while a large image is still being downscaled sends without it (preparation isn't in the drafts, so `canSendPrompt` passes) | Accepted | Pending preparations block Send and Enter |
| 2 | m | A clipboard payload with an image and `text/plain` loses the text (paste default cancelled) | Accepted | Keep the native paste when plain text is present; still attach the image files |
| 3 | m | A draft lightbox open across a send keeps blob URLs that the clear revokes | Accepted | Revocation can't pull URLs from under an open viewer (see fix commit) |
| 4 | m | A successful send wipes validation errors raised after submission | Accepted | Errors are cleared only by the add that replaces them / by the user, not by send success |
| 5 | m | Paste test bypasses focus; send fixture can't exercise delayed success/rejection | Accepted | Fixture returns the promise; deferred preparation, selective clear, rejection and focused-answer-field paste tests. Real click-to-focus stays a Section 11 manual check |

Fix commit: see handoff.
