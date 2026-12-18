# Section 6 review triage (Sol, gpt-6.2-sol)

Commits reviewed: 237aa20f, 685ffd4d, 121b9144 (diff file, Mode B). Report: 4 major, 6 minor.

| # | Sev | Finding | Verdict | Fix |
|---|---|---|---|---|
| 1 | M | Zoom-out reads `scrollLeft/Top` after `flushSync` shrank the image (clamped), so the anchor jumps | Accepted (code reads them after the resize) | Capture offsets before `flushSync` |
| 2 | M | Lightbox mints once per showing only; a reattach (new cache/origin) while open keeps the old URL, and a disposed cache's rejection marks the item unavailable | Accepted | Mint key = (cache, session, showing); results from a superseded cache dropped |
| 3 | M | Menu removed when the preview can't decode (TIFF), losing Save / Copy path / Open in editor | Accepted | Menu stays on the unavailable state; each action gated by its own needs |
| 4 | M | "Open in browser" uses `window.open`; Electron has no `setWindowOpenHandler`, so it opens a child Electron window | Accepted | New host callback `onOpenExternalUrl`, wired in `SdkSessionPane` to `window.taskflow.openExternalUrl` (browser: new tab); lightbox "Open original" uses it too |
| 5 | m | Focus return uses `document.activeElement`; a browser that doesn't focus links on click returns focus elsewhere | Declined | Chromium (Electron, the dev UI) focuses links and `tabIndex` elements on click; not worth widening `openViewer` |
| 6 | m | Empty space in the centred wrapper beside a narrow image doesn't close | Accepted | Layout-only wrapper `pointer-events: none`, content re-enabled |
| 7 | m | A local SVG's `#fragment` is not carried into the lightbox | Accepted | `ChatImage` forwards its fragment; the lightbox applies it to the start item of any kind |
| 8 | m | Any rejected direct fetch disables Copy until reload; size/format errors are silent | Partly accepted | The "blocked" mark expires (retry later). Error surfacing declined: session-ui has no toast; noted for Section 11 |
| 9 | m | Electron IPC validator accepts paths the backend's matcher rejects | Accepted | One shared route matcher used by backend and Electron |
| 10 | m | Browser Save navigates the chat document; a 404 replaces the chat | Accepted | Download through a hidden iframe |

Fix commit: see handoff.
