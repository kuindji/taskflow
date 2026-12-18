# Section 5: desktop media in the chat

t3code sources (web): `apps/web/src/components/ChatMarkdown.tsx:446-479` (urlTransform, `file:` rewrite via `markdown-links.ts:34-44`), `:1793-1815` (links to media), `:2013-2214` (the `img` decision order), `chat/ChatMarkdownMedia.tsx` (`ChatMarkdownImage`, `ChatMarkdownAssetImage`, fallback pill), `media/MediaVideoPlayer.tsx`, `InlineAudioPreview`, `TimelineUserMessageRow.tsx:650-1060` + `TimelineUserMessageRow.logic.ts` (`loneImageFrameSize`: ≤192 px tall, never upscaled, ≥24 px wide; collage), `TimelineWorkEntryRow.tsx:379-408, 877-888` (viewed images), `V2ItemInspector.tsx:185-197` (tool-output images), `packages/client-runtime/src/state/assets.ts` + `assetUrlMinter.ts` (cache, refresh, keep-shown URL, 6 in flight).

### Task 5.1: media URL cache (DOM-free, shared with mobile)

**Files:**
- Create: `packages/session-ui/src/media/media-url-cache.ts` (+ test); export from `packages/session-ui/src/core.ts`.

**Consumes:** `SdkTransport.sendRequest`, `MSG.MEDIA_URL_CREATE`, `mediaResourceKey`, `MEDIA_LIMITS`.

**Produces:**
```ts
type MediaUrlState =
  | { status: "loading"; url: null }
  | { status: "ready"; url: string; revision?: string; width?: number; height?: number }
  | { status: "unavailable"; url: null; reason: "not-found" | "forbidden" | "unsupported" | "offline" };
createMediaUrlCache(opts: { transport: SdkTransport; origin: string; now?: () => number; maxInFlight?: number }): {
  get(sessionId: string, resource: SdkMediaResource): MediaUrlState;
  subscribe(listener: () => void): () => void;        // for useSyncExternalStore
  refresh(sessionId: string, resource: SdkMediaResource): void;  // after an <img> load error
  dispose(): void;
}
```
Rules: one mint per resource key until it is older than `urlRefreshMs`, then re-mint in the background while keeping the shown URL (t3 "keep shown URL"); at most 6 requests in flight; an "unknown message type" error marks the whole cache `unsupported` and stops minting (Review Focus 3); `refresh` re-mints once per failure, never in a loop (a second failure within 10 s → `unavailable`); `url` = `origin + response.url`.

Tests (fake transport and clock): two `get`s of one resource → one request (Review Focus 5); a 7th concurrent mint waits; after 31 min `get` returns the old URL and issues one new request, then the new URL; unknown-type error → `unsupported` for every later resource with no more requests; `refresh` twice quickly → `unavailable`.

- [ ] failing tests → implement → `bun test packages/session-ui/src/media/media-url-cache.test.ts` → commit `feat(session-ui): signed media URL cache`.

### Task 5.2: media context and hooks

**Files:**
- Create: `packages/session-ui/src/media/MediaContext.tsx` (`SdkMediaProvider`, `useMediaUrl(resource | null)`, `useSessionMedia()` → `{ sessionId, cache, openViewer }`).
- Modify: `SdkSessionView.tsx` (new prop `mediaOrigin?: string`; builds one cache per `(transport, origin)`; without `mediaOrigin` media shows the placeholder), `packages/ui/src/components/workspace/SdkSessionPane.tsx` (passes `originFor(backendId)`).

`openViewer` is a no-op until Section 6 wires the lightbox.

- [ ] Steps: implement with a small render test in `SdkSessionView.test.tsx` (a file image mints through the fake transport) → run that file → commit `feat(session-ui): media context for SDK chats`.

### Task 5.3: markdown images and links to media

**Files:**
- Create: `packages/session-ui/src/media/ChatImage.tsx` (`ChatImage`, `MediaUnavailable`), `ChatVideo.tsx`, `ChatAudio.tsx`.
- Modify: `markdown/SdkMarkdown.tsx` (urlTransform lets `file:` through by rewriting it to the decoded path; `img` and `a` overrides), its test.

`img` order (t3): empty/blocked → `MediaUnavailable`; video extension → `ChatVideo`; audio → `ChatAudio`; direct → `<img>` (`//` → `https:`); file → `ChatImage` with `{kind:"file", path}` + fragment; a file path whose extension is not media → the existing file link. `ChatImage`: reserves `width`/`height` from the mint (max 480×480 box), `loading="lazy"`, `onError` → `cache.refresh`, click / Enter / Space → `openViewer`. `a`: when `isMediaLinkTarget(href)` and no modifier key, a click opens the viewer instead of the editor/browser; with a modifier the old behaviour stays.

Tests (`SdkMarkdown` test file, one file run): `![](/tmp/a.png)` renders an `<img>` whose src is `origin + /api/media/…` from the fake transport; `![](https://x.test/a.png)` renders the URL directly with no request; `![](file:///tmp/a.png)` mints `/tmp/a.png`; `![](notes.txt)` renders a file link; `[shot](/tmp/a.png)` click calls `openViewer`, cmd-click calls `onOpenFile`; an unsupported backend renders "Image unavailable".

- [ ] failing tests → implement → run → commit `feat(session-ui): local images and image links in chat markdown`.

### Task 5.4: viewed images, tool-output images, user attachments

**Files:**
- Modify: `components/WorkLog.tsx` / `FileReadResult.tsx` (completed `file_read` of an image → thumbnail, max 16 rem tall), `SdkToolCallCard.tsx` (`outputImages` → thumbnails via `{kind:"tool-output"}`), `SdkTimeline.tsx` user message (attachments: one image → `loneImageFrameSize` frame; 2–4 → collage grid; `{kind:"attachment"}`), and a "viewed images" strip under a work group listing that group's viewed images (t3 `ViewedImagesTimelineRow`), pending reads show an empty frame and mint nothing.
- Create: `packages/session-ui/src/media/lone-image-frame.ts` (pure port of `loneImageFrameSize`, + test).

Tests: `loneImageFrameSize` cases from t3's logic test (tall, wide, tiny); a running `file_read` of `a.png` mints nothing; a completed one mints once; a `tool_call` with two `outputImages` renders two images; a user message with three attachments renders a collage of three.

- [ ] failing tests → implement → run each test file alone → commit `feat(session-ui): viewed, tool-output and attached images in the timeline`.
