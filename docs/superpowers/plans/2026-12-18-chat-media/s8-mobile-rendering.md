# Section 8: mobile media in the chat

t3code sources (`apps/mobile/src`): `native/EnrichedMarkdownText.tsx:404-464`, `native/useMarkdownImageSource.ts`, `native/useRetryingImageSource.ts`, `features/threads/ThreadFeed.tsx:4254-4367` (`renderMarkdownImage`, `renderViewedImage`), `:1062-1190` (`UserMessageMedia` collage), `features/threads/ThreadMarkdownImage.tsx` (expo-image, `cachePolicy="memory-disk"`, `knownSize`, SVG via `react-native-svg`), `lib/assetImageSource.ts` (stable `cacheKey`), `ThreadMarkdownVideo.tsx` + `components/MediaVideoPlayer.tsx`.

**Read the renderer's own types first:** the pinned fork (`packages/mobile/deps/react-native-enriched-markdown-1.2.0-t3.21-cc403e25.tgz`, the same blob t3 uses) → `src/types/MarkdownTextProps.ts` (`renderers` slots, `resolveImageSource`, `onImagePress`, `onLinkPress`) and `src/types/markdownBlocks.ts`. Facts the plan relies on (Sol R1): the image slot receives a `MarkdownImageBlock` with `url` and `altText`; `image`, `video` and `link` slots each replace only their own block kind, and only for a paragraph holding just that block outside lists; **a replaced block owns its presses** (no `onImagePress` for it); `onImagePress({ url })` fires for native images with the original Markdown URL; `resolveImageSource` is called once per image occurrence and a settled source is cached (only a remount with a new `key` resolves again).

**Consumes:** Section 4b cache, `MediaItem`, `messageMediaItems`, `galleryAt`, `loneImageFrameSize`, `fitImageBox`; Section 1 classifiers.

### Task 8.1: dependencies, connection facts, provider

**Files:**
- Modify: `packages/mobile/package.json` (`expo-image`, `expo-video`, `expo-audio`, `react-native-svg`, `expo-file-system`, at the versions `bunx expo install` picks for SDK 58), `app.config.ts` plugins as they require, `src/generated/licenses.json` (`bun packages/mobile/scripts/gen-licenses.ts`).
- Modify: `src/lib/connection-controller.ts` (after its stale-response and protocol checks, `:287-307`, record `media: { origin, supported, attachments }` from the accepted `SYSTEM_INFO` and the active `MobileTarget`; refreshed on every accepted handshake, null on reset and machine switch), `src/connection/ConnectionProvider.tsx` (maps `media` into the context, `:41`), `useConnection.ts`.
- Create: `src/session/media/MediaProvider.tsx` (cache per `(transport, origin, supported)`, rebuilt when any changes, so an old→new backend reconnect at the same origin turns media on; `generation` counter bumped on reconnect; `openViewer` no-op until Section 9).
- Modify: `SessionScreen.tsx` (wrap the chat).

Tests: `connection-controller.test.ts` — `media` appears only after an accepted handshake, a stale response doesn't set it, an old→new backend reconnect flips `supported`, a machine switch clears it.

- [ ] Steps: `bunx expo install …` in `packages/mobile` (worktree `bun install` quirk: native-app handoff "Facts for the next step") → failing test → implement → `bun run --cwd packages/mobile typecheck` → commit `feat(mobile): media facts from the handshake and a media provider`.

### Task 8.2: markdown images

**Files:**
- Create: `src/session/media/ChatImage.tsx` (expo-image `contentFit="contain"`, `cachePolicy="memory-disk"`, `cacheKey` = resource key + `revision` when present; `fitImageBox` against the available width; SVG: fetch ≤ 1 MiB, sanitise per `00-design.md`, render with `react-native-svg` `SvgXml`; images over 50 MiB → placeholder), `MediaUnavailable.tsx`, `ChatVideo.tsx` (expo-video `VideoView nativeControls`, player created when visible), `ChatAudio.tsx` (expo-audio play/pause row), `src/lib/markdown-image-source.ts` (+ test), `src/lib/svg-sanitize.ts` (+ test).
- Modify: `session/AssistantText.tsx`.

`AssistantText`:
- Delete `BLOCK_IMAGE`. `MARKDOWN_RENDERERS` stays a module constant: `image: (block) => <MarkdownMediaBlock url={block.url} alt={block.altText} />`, which dispatches by kind: `![](clip.mp4)` → `ChatVideo`, `![](tone.m4a)` → `ChatAudio`, everything else → `ChatImage` and `video`/`link` slots as needed (each component reads the media context, so the object never changes). Block components own their presses: tap → `openViewer(galleryAt(messageMediaItems({ markdown }), key))`.
- **Task 8.1b first:** create the Expo module `packages/mobile/modules/taskflow-media-viewer` with one function, `makeThumbnail(fileUri, maxPixel, budget: { maxPixels, maxFrames }): Promise<{ uri, width, height } | { error: "too-large" | "unreadable" }>` (ImageIO properties check, then `CGImageSourceCreateThumbnailAtIndex` with `kCGImageSourceThumbnailMaxPixelSize`; first frame of animations), with a Swift unit-free check on the simulator. Section 9 adds the viewer to the same module.
- **Every image goes through `src/native/media-file-cache.ts`** (create, + test of its pure parts): `localOriginalFor(item): Promise<{ uri; mimeType }>` downloads the bytes (`mintFresh` for resources, which also returns the revision; the URL for direct `https`) with `expo-file-system` into the app cache, aborting past 50 MiB **while receiving**; `localThumbnailFor(item): Promise<string>` = `makeThumbnail(original, 2048, { maxPixels: 100e6, maxFrames: 200 })`. Files live under `<cache>/media/<machineId>/`, keyed by session id + resource key + revision (or URL hash), reused across renders, with a **shared 500 MiB budget** for originals and thumbnails (LRU eviction by last use; files held by a mounted renderer, the viewer or an export are pinned until released). A machine switch deletes the previous machine's folder; a new revision (the file changed) bumps that message's markdown `key` so the native occurrence re-resolves. Signed URLs therefore never reach the fork's downloader or expo-image, and expiry can't break an already-cached image.
- `resolveImageSource` for native images (lists, tables, inline): `localThumbnailFor(item)` → `{ uri: file://… }`; SVG, blocked or failed → **reject** (placeholder; never `undefined`, which would make the fork fetch the raw path). Block images (`ChatImage`) use the same cache.
- `EnrichedMarkdownText` gets `key={generation}` (bumped on reconnect) so failed native images resolve again; the `MediaProvider` retains each message's resources while it is mounted.
- `onImagePress({ url })` (native images; the item is built with `kind: "image"`, since the URL may have no extension) and `onLinkPress` for `isMediaLinkTarget(url)` (image and video; a linked thumbnail reports its link target and follows it) → `openViewer(…)`; audio links in running text → `AudioSheet` (a small bottom sheet with an expo-audio player; create `src/session/media/AudioSheet.tsx`); otherwise `openViewer(galleryAt(messageMediaItems(…), mediaItemFromDestination(url)))`; other links keep `webLinkUrl`. **Known limitation:** the fork fires no press for GFM table images; they open via the gallery from any other media in the message. Assistant items with `generatedImages` render them after the text as block images.

Tests: `markdown-image-source.test.ts` (direct, `//` → `https:`, file, relative, blocked, `data:`); a `MarkdownMediaBlock` test (video embed → `ChatVideo`, audio embed → `ChatAudio`, extensionless https image → `ChatImage`); `media-file-cache.test.ts` with a fake downloader (a new revision for the same path gives a new file and the old one becomes evictable; going over the budget evicts the least recently used unpinned file; a machine switch empties that machine's folder; (a stream without `Content-Length` that passes 50 MiB is aborted and leaves no file; the same key twice downloads once; an oversized header is refused); `svg-sanitize.test.ts` (drops `<script>`, `<image href="https://…">`, `onload`, external `url(…)`; keeps `#` refs; over 1 MiB → null).

- [ ] failing tests → implement → typecheck → commit `feat(mobile): images, video and audio in chat markdown`.

### Task 8.3: viewed images, tool-output images, attachments

**Files:** Modify `src/lib/feed-rows.ts` (user rows carry `attachments`, tool rows `outputImages`, assistant rows `generatedImages`; the memo comparisons in `feed-rows.ts:71-77`, `UserTurn.tsx:40-41` and `AssistantText.tsx:85` include them) + test, `session/UserTurn.tsx` (one → `loneImageFrameSize`; several → collage 192 / 96), `session/WorkItemRow.tsx` / `WorkGroup.tsx` (completed image `file_read` → thumbnail; `outputImages` → thumbnails; two-column viewed-images grid under a work group; pending reads empty frames).

Tests: `feed-rows.test.ts` — a user message with attachments and a tool call with `outputImages` carry them; a change to only `attachments` produces an unequal row; an already-rendered answer receiving a `generatedImages`-only upsert re-renders; an image-only answer (empty text) renders its images.

- [ ] failing tests → implement → typecheck → commit `feat(mobile): viewed, tool-output and attached images`.
