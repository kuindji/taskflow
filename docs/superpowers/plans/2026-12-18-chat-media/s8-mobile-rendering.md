# Section 8: mobile media in the chat

t3code sources (`apps/mobile/src`): `native/EnrichedMarkdownText.tsx:404-464`, `native/useMarkdownImageSource.ts`, `native/useRetryingImageSource.ts`, `features/threads/ThreadFeed.tsx:4254-4367` (`renderMarkdownImage`, `renderViewedImage`), `:1062-1190` (`UserMessageMedia` collage), `features/threads/ThreadMarkdownImage.tsx` (expo-image, `cachePolicy="memory-disk"`, `knownSize`, SVG via `react-native-svg`), `lib/assetImageSource.ts` (stable `cacheKey`), `ThreadMarkdownVideo.tsx` + `components/MediaVideoPlayer.tsx`.

**Read the renderer's own types first:** the pinned fork (`packages/mobile/deps/react-native-enriched-markdown-1.2.0-t3.21-cc403e25.tgz`, the same blob t3 uses) → `src/types/MarkdownTextProps.ts` (`renderers` slots, `resolveImageSource`, `onImagePress`, `onLinkPress`) and `src/types/markdownBlocks.ts`. Facts the plan relies on (Sol R1): the image slot receives a `MarkdownImageBlock` with `url` and `altText`; `image`, `video` and `link` slots each replace only their own block kind, and only for a paragraph holding just that block outside lists; **a replaced block owns its presses** (no `onImagePress` for it); `onImagePress({ url })` fires for native images with the original Markdown URL; `resolveImageSource` is called once per image occurrence and a settled source is cached (only a remount with a new `key` resolves again).

**Consumes:** Section 4b cache, `MediaItem`, `messageMediaItems`, `galleryAt`, `loneImageFrameSize`, `fitImageBox`; Section 1 classifiers.

### Task 8.1: dependencies, connection facts, provider

**Files:**
- Modify: `packages/mobile/package.json` (`expo-image`, `expo-video`, `expo-audio`, `react-native-svg`, `expo-file-system`, at the versions `bunx expo install` picks for SDK 58), `app.config.ts` plugins as they require, `src/generated/licenses.json` (`bun packages/mobile/scripts/gen-licenses.ts`).
- Modify: `src/connection/app-connection.ts` + `useConnection.ts` — publish `media: { origin: string; supported: boolean } | null` from the successful handshake (origin of the active `MobileTarget`, `supported` = `SYSTEM_INFO.media?.version === 1`), refreshed on reconnect, null on reset and machine switch.
- Create: `src/session/media/MediaProvider.tsx` (cache per `(transport, origin)`, disposed on change; `generation` counter bumped on reconnect; `openViewer` no-op until Section 9).
- Modify: `SessionScreen.tsx` (wrap the chat).

Tests: `app-connection` test — `media` appears after the handshake with the target origin, flips `supported` from `SYSTEM_INFO`, clears on machine switch.

- [ ] Steps: `bunx expo install …` in `packages/mobile` (worktree `bun install` quirk: native-app handoff "Facts for the next step") → failing test → implement → `bun run --cwd packages/mobile typecheck` → commit `feat(mobile): media facts from the handshake and a media provider`.

### Task 8.2: markdown images

**Files:**
- Create: `src/session/media/ChatImage.tsx` (expo-image `contentFit="contain"`, `cachePolicy="memory-disk"`, `cacheKey` = resource key + `revision` when present; `fitImageBox` against the available width; SVG: fetch ≤ 1 MiB, sanitise per `00-design.md`, render with `react-native-svg` `SvgXml`; images over 50 MiB → placeholder), `MediaUnavailable.tsx`, `ChatVideo.tsx` (expo-video `VideoView nativeControls`, player created when visible), `ChatAudio.tsx` (expo-audio play/pause row), `src/lib/markdown-image-source.ts` (+ test), `src/lib/svg-sanitize.ts` (+ test).
- Modify: `session/AssistantText.tsx`.

`AssistantText`:
- Delete `BLOCK_IMAGE`. `MARKDOWN_RENDERERS` stays a module constant: `image: (block) => <MarkdownImageBlock url={block.url} alt={block.altText} />` and `video`/`link` slots as needed (each component reads the media context, so the object never changes). Block components own their presses: tap → `openViewer(galleryAt(messageMediaItems({ markdown }), key))`.
- `resolveImageSource` for native images (lists, tables, inline): `markdownImageRequest(url)` → direct → `{ uri }`; resource → wait for the cache's `ready` and return `{ uri }`; blocked/unavailable → **reject** (keeps the placeholder; never return `undefined` for a non-direct source, which would make the fork fetch the raw path).
- `EnrichedMarkdownText` gets `key={generation}` so a reconnect re-resolves native images; expired URLs of already-loaded images don't matter (bytes are cached natively).
- `onImagePress({ url })` and `onLinkPress` for `isMediaLinkTarget(url)` (image, video, audio) → `openViewer`; other links keep `webLinkUrl`.

Tests: `markdown-image-source.test.ts` (direct, `//` → `https:`, file, relative, blocked, `data:`); `svg-sanitize.test.ts` (drops `<script>`, `<image href="https://…">`, `onload`, external `url(…)`; keeps `#` refs; over 1 MiB → null).

- [ ] failing tests → implement → typecheck → commit `feat(mobile): images, video and audio in chat markdown`.

### Task 8.3: viewed images, tool-output images, attachments

**Files:** Modify `src/lib/feed-rows.ts` (user rows carry `attachments`, tool rows `outputImages`; the memo comparisons in `feed-rows.ts:71-77` and `UserTurn.tsx:40-41` include them) + test, `session/UserTurn.tsx` (one → `loneImageFrameSize`; several → collage 192 / 96), `session/WorkItemRow.tsx` / `WorkGroup.tsx` (completed image `file_read` → thumbnail; `outputImages` → thumbnails; two-column viewed-images grid under a work group; pending reads empty frames).

Tests: `feed-rows.test.ts` — a user message with attachments and a tool call with `outputImages` carry them; a change to only `attachments` produces an unequal row.

- [ ] failing tests → implement → typecheck → commit `feat(mobile): viewed, tool-output and attached images`.
