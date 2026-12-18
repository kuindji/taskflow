# Section 8: mobile media in the chat

t3code sources (`apps/mobile/src`): `native/EnrichedMarkdownText.tsx:404-464` (`renderers.image`, `resolveImageSource`, `onImagePress`), `native/useMarkdownImageSource.ts`, `native/useRetryingImageSource.ts` (re-run parked failures when the resolver identity changes), `features/threads/ThreadFeed.tsx:4254-4367` (`renderMarkdownImage`, `renderViewedImage`), `:1062-1190` (`UserMessageMedia` collage), `features/threads/ThreadMarkdownImage.tsx` (expo-image, `cachePolicy="memory-disk"`, `knownSize`, SVG via `react-native-svg` `SvgAst`), `markdownImageSize.ts` (480×480 max, `MarkdownImageAvailableWidthContext`), `lib/assetImageSource.ts` (stable `cacheKey`), `ThreadMarkdownVideo.tsx` + `components/MediaVideoPlayer.tsx` (expo-video), `features/threads/messageImageGallery.ts`, `lib/filePreviewGallery.ts`, `components/ui/FilePreviewGallery.tsx`.

Library facts (fork `deps/react-native-enriched-markdown-1.2.0-t3.21-cc403e25.tgz`, unchanged at t3 HEAD): `renderers.image` replaces a paragraph that is only an image or link (outside lists); other images stay native and go through `resolveImageSource(image) → { uri, headers? } | undefined | Promise`, called once per image (remount with a `key` to start over); `onImagePress({ url })`.

**Behaviour change to flag:** Section 6 of the native-app plan blocked remote `http(s)` markdown images so a chat never contacts a third party. The owner asked for t3code's behaviour, which loads them. This section loads them (direct images) and records the change in the handoff.

### Task 8.1: dependencies and media wiring

**Files:**
- Modify: `packages/mobile/package.json` (`expo-image`, `expo-video`, `expo-audio`, `react-native-svg`, `expo-file-system`, each at the version `bunx expo install` picks for SDK 58), `app.config.*` plugins as those packages require.
- Create: `packages/mobile/src/session/media/MediaProvider.tsx` — builds Section 5's `createMediaUrlCache({ transport, origin })` from `useConnection()` (`transport`, and the current machine's origin from the `MobileTarget`); `useMediaUrl(resource | null)`; when the machine's `SYSTEM_INFO.mobileProtocol.current < 2` the cache is not created and every media state is `unavailable/unsupported`.
- Modify: `SessionScreen.tsx` (wrap the chat in the provider), `scripts/gen-licenses.ts` output (`bun packages/mobile/scripts/gen-licenses.ts`).

- [ ] Steps: `bunx expo install …` from `packages/mobile` (worktree `bun install` quirk: see the native-app handoff "Facts for the next step") → implement → `bun run --cwd packages/mobile typecheck` → commit `feat(mobile): media URL provider and media dependencies`.

### Task 8.2: markdown images

**Files:**
- Create: `packages/mobile/src/session/media/ChatImage.tsx` (expo-image, `contentFit="contain"`, `cachePolicy="memory-disk"`, `cacheKey` = `mediaResourceKey + revision` when a revision exists, size from the mint or 480×480 box fit to the available width; SVG through `react-native-svg`), `MediaUnavailable.tsx`, `ChatVideo.tsx` (expo-video `VideoView nativeControls`), `ChatAudio.tsx` (expo-audio play/pause row), `lib/markdown-image-source.ts` (pure: `markdownImageRequest(src) → { kind: "direct", uri } | { kind: "resource", resource } | { kind: "blocked" }` from `classifyMarkdownMediaSource`, `//` → `https:`; + test), `session/media/useRetryingImageSource.ts` (port).
- Modify: `session/AssistantText.tsx` — remove `BLOCK_IMAGE`; `MARKDOWN_RENDERERS` stays a module constant and gains `image: (img) => <MarkdownImageBlock href={img.href} alt={img.alt} />` (the component reads the media context, so the renderers object never changes); `resolveImageSource` = the retrying resolver over the media cache (direct → `{ uri }`; resource → wait for `ready` and return `{ uri }`; unavailable → reject); `onImagePress` and media links in `onLinkPress` (`isMediaLinkTarget`) open the viewer (Section 9; until then a no-op hook from the provider); other links keep `webLinkUrl`.

Tests: `markdown-image-source.test.ts` (direct, file, relative, blocked, `//`); `bun test` it alone.

- [ ] failing tests → implement → typecheck → commit `feat(mobile): images in chat markdown`.

### Task 8.3: viewed images, tool-output images, attachments

**Files:**
- Modify: `session/WorkItemRow.tsx` / `WorkGroup.tsx` (completed image `file_read` → thumbnail; `outputImages` → thumbnails; a two-column viewed-images grid under a work group, pending reads as empty frames), `session/UserTurn.tsx` (attachments: one image framed like the desktop `loneImageFrameSize` — import it from `@taskflow/session-ui/core`; several → collage heights 192 / 96), `lib/feed-rows.ts` if rows need the new fields (+ its test).

Tests: `feed-rows.test.ts` cases for a user message with attachments and a tool call with `outputImages` (the row carries them).

- [ ] failing tests → implement → typecheck → commit `feat(mobile): viewed, tool-output and attached images`.
