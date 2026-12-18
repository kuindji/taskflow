# Section 5: desktop media in the chat

t3code sources (web): `apps/web/src/components/ChatMarkdown.tsx:446-479` (urlTransform, `file:` handling via `markdown-links.ts:34-44`), `:1793-1815` (links to media), `:2013-2214` (the `img` decision order), `chat/ChatMarkdownMedia.tsx` (`ChatMarkdownImage`, `ChatMarkdownAssetImage`, fallback pill), `media/MediaVideoPlayer.tsx` (`preload="none"` until visible), `InlineAudioPreview`, `TimelineUserMessageRow.tsx:650-1060` (lone image, collage), `TimelineWorkEntryRow.tsx:379-408, 877-888` (viewed images), `V2ItemInspector.tsx:185-197` (tool-output images).

**Consumes (Section 4b):** `createMediaUrlCache`, `MediaItem`, `messageMediaItems`, `loneImageFrameSize`, `fitImageBox`. **Section 1:** `classifyMarkdownMediaSource`, `isMediaLinkTarget`, `mediaKindFromPath`.

### Task 5.1: media context

**Files:**
- Create: `packages/session-ui/src/media/MediaContext.tsx` (`SdkMediaProvider`, `useMediaUrl(resource | null)` = `retain` in an effect + `useSyncExternalStore(get)`, `useSessionMedia()` → `{ sessionId, cache, openViewer(items, index) }`).
- Modify: `SdkSessionView.tsx` (prop `media?: { origin: string; readSupported: boolean; attachmentsSupported: boolean }`, passed down to the composer; one cache per `(transport, origin)`, disposed when either changes), `packages/ui/src/stores/backend-store.ts` (the per-backend handshake record at `:284` keeps `{ origin, readSupported, attachmentsSupported }` from `SYSTEM_INFO`, updated on every rehandshake), `packages/ui/src/providers/WebSocketProvider.tsx` (the Vite dev boot path, `connectDevRenderer`, publishes the same record for its single connection), `packages/ui/src/components/workspace/SdkSessionPane.tsx` (reads origin + `media` from that record through a store selector, so a reattach at a new SSH port or an old→new backend upgrade rebuilds the cache).

`openViewer` is a no-op until Section 6.

- [ ] Steps: a render test in `SdkSessionView.test.tsx` (a file image mints through the fake transport; a changed `media.origin` or `media.readSupported` rebuilds the cache; Vite boot publishes the record; a `backend-store` test: rehandshake with `media` present after an old backend updates the record) → run that file → commit `feat(session-ui): media context for SDK chats`.

### Task 5.2: markdown images and links to media

**Files:**
- Create: `media/ChatImage.tsx` (`ChatImage`, `MediaUnavailable`), `media/ChatVideo.tsx`, `media/ChatAudio.tsx`.
- Modify: `markdown/SdkMarkdown.tsx` (+ its test).

URL handling: react-markdown's `urlTransform(url, key, node)`: for `key === "src"` on `img`, return the raw destination unless `classifyMarkdownMediaSource` says blocked (so `data:`, `blob:`, `//`, `file:` and paths reach the component undecoded); for `href`, keep today's rules, plus `file:` URLs pass through raw. Components classify the raw value once.

`img` order (t3): blocked → `MediaUnavailable`; video → `ChatVideo`; audio → `ChatAudio`; direct → `ChatImage` with a direct source (`//` → `https:`; the same wrapper, viewer and media actions as minted images); file → `ChatImage` with `{ kind: "file", path }` (fragment re-appended to the URL); a file whose extension is not media → the existing file link. `ChatImage` sizes from the mint (`fitImageBox`), `loading="lazy"`, `onError` → `reportLoadError`, click / Enter / Space → `openViewer` with the message's `messageMediaItems`. `a`: `isMediaLinkTarget(href)` (image, video or audio) and no modifier → `openViewer(galleryAt(messageMediaItems(…), mediaItemFromDestination(href)))`; a linked thumbnail (`[![](a.png)](b.png)`) follows the link destination; with a modifier the existing behaviour (`onOpenFile` / new tab).

Tests (one file run): `![](/tmp/a.png)` → `<img>` src `origin + /api/media/…`; `![](https://x.test/a.png)` → no request; `![](file:///tmp/%C3%A9.png)` mints `/tmp/é.png`; `![](</tmp/a%23b.png>)` mints `/tmp/a#b.png`; `![](data:image/png;base64,iVBO)` renders directly; `![](notes.txt)` → file link; `[shot](/tmp/a.png)` click → `openViewer`, cmd-click → `onOpenFile("/tmp/a.png")`; `[src](src/x.ts:12)` still opens the editor at line 12; unsupported backend → "Image unavailable"; a message holding only `[shot](/tmp/a.png)` opens a one-item viewer; `[song](/tmp/a.m4a)` opens the viewer with an audio item; `![](https://x.test/a.png)` click opens the viewer.

- [ ] failing tests → implement → run → commit `feat(session-ui): local images and image links in chat markdown`.

### Task 5.3: viewed images, tool-output images, user attachments

**Files:** Modify the assistant message row in `SdkTimeline.tsx` (`generatedImages` → images after the text, `{ kind: "file" }`), `components/WorkLog.tsx` / `FileReadResult.tsx` (completed `file_read` of an image → thumbnail ≤ 16 rem tall), `SdkToolCallCard.tsx` (`outputImages` → thumbnails, `{ kind: "tool-output" }`), `SdkTimeline.tsx` (user message attachments: one → `loneImageFrameSize`, 2–4+ → collage grid; `{ kind: "attachment" }`; and a viewed-images strip under a work group with `data-image-gallery`; pending reads render an empty frame and mint nothing).

Tests: a running `file_read` of `a.png` mints nothing; completed → one mint; a `tool_call` with two `outputImages` → two images; a user message with three attachments → collage of three; the work group strip lists each viewed path once.

- [ ] failing tests → implement → run each file alone → commit `feat(session-ui): viewed, tool-output and attached images in the timeline`.
