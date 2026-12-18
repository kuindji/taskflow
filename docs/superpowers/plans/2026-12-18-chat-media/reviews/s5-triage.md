# Section 5 review triage (Sol, gpt-6.2-sol)

Reviewed commits 1c298580, 5809e0f5, 50eb7c85 (Mode B, diff file). 4 major + 6 minor; verified by reading the code, each fix lands with a failing test first.

| # | Sev | Finding | Verdict | Fix |
|---|---|---|---|---|
| 1 | M | Two `<img>`s of one URL both erroring (strip + expanded Read row) mark the resource unavailable for good, even after the re-mint succeeds | Accepted: `reportLoadError` counts errors by time, not by URL | `reportLoadError(sessionId, resource, failedUrl)`: ignore a URL that isn't the current one or was already reported; a second failure needs a new URL |
| 2 | M | The 6-mint limit is per chat, not per backend (split panes each get a cache) | Accepted (design: "6 per backend") | Caches shared and ref-counted per `(transport, origin, readSupported)` |
| 3 | M | The URL refresh at ~30 min swaps `src` on playing audio/video, which reloads it | Accepted | Players keep the URL they started with; on an error they take the fresh URL and restore position |
| 4 | M | `[shot](C:\Users\me\a.png)` is inert: react-markdown encodes `\` as `%5C` before the drive-path check | Accepted | Link transform recognises encoded separators after a drive letter |
| 5 | m | `[![](/tmp/a.png)](#details)` opens the viewer instead of the fragment; `[![](notes.txt)](https://…)` nests anchors | Accepted | Fragment links own their image too; a non-media embed inside a link renders a plain label |
| 6 | m | `[seek](/tmp/movie.mp4#t=30)`: cmd-click sends `…mp4#t=30` to the editor; the viewer item loses `#t=30` | Editor part accepted (use the classified path). Viewer fragment deferred to Section 6 (the viewer owns playback position) | |
| 7 | m | The gallery holds `![](notes.txt)` (rendered as a file link) and, for user messages, markdown images that plain-text bubbles never render | Accepted | Markdown gallery uses the renderer's eligibility; user galleries come from attachments only |
| 8 | m | After a reattach the first commit still shows the old origin's URL | Accepted | Provider exposes a cache only when its key matches the current props (falls out of #2) |
| 9 | m | A lone attachment in a narrow pane keeps its height with `object-cover`, cropping the sides | Accepted | Frame scales with `aspect-ratio` + `max-width: 100%` |
| 10 | m | No test of a mounted read going running → completed | Accepted | Test: zero mints while pending, one after completion with strip + expanded card both showing it |

Fix commit: 4c4b5b10 (failing test first for rows 1–9; row 10 test-only).
