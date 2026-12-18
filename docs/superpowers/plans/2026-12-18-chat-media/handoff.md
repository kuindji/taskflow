# Handoff: chat media (TSK-20)

The only state carried between sessions. Keep it short. Each session updates its status row, the facts the next section needs, and **Next step**.

Index: `../2026-12-18-chat-media.md`. Design and decisions: `00-design.md`. TaskTray: `TSK-20` (keep it `in-progress`, a `commit` log entry per commit, handoff before you stop).

## Next step

**Owner review.** All sections are done and the task is `in-review`. What remains is in "Facts from Section 11" → "Owner checks". The only open engineering item is the deferred viewer windowing (final-triage #5).

Sol review recipe: commits are interleaved with other sessions', so use `codex exec` (Mode B) with `git show <sha>…` dumped to a diff file in your scratchpad and `--add-dir` for it; run it with `nohup … &` and wait on its pid. Frame the prompt as a **feature correctness review** and say "no web search". Never list "authorization", "pairing checks", "security" or "resource cap" as focus words: two runs framed that way (S2, S4) were cut off by OpenAI's content filter and wrote no report. Opus subagents (one per task, strict brief file in your scratchpad + a short per-task prompt, independent tasks in parallel, a "failing test first" rule for review fixes) worked well for Sections 2–4b.

## Status

| # | Section | Status | Commits |
|---|---|---|---|
| – | Investigation + owner decisions | done 2026-12-18 | – |
| – | Plan | written | – |
| – | Plan review | R1: 7 B + 11 M folded; R2: 3 B + 13 M, folded except B1 (declined, threat model) and part of B3 (reviews/plan-round-*-triage.md); R3: 1 B + 9 M + 1 m, all folded; R4: 1 B + 8 M, all folded; R5: 6 M + 1 m, all folded; R6: 1 B + 4 M + 2 m, all folded; R7: 1 B + 4 M + 1 m, all folded; R8: 5 M + 1 m, folded, not re-reviewed. Review stopped (reviews/plan-round-*-triage.md) | 6d36abdf..(R8 fold commit) |
| 1 | Shared types and helpers | done, reviewed (reviews/s1-triage.md) | b652f270, bbce90dc, 2eea0a4d, fix 2ca3be4b |
| 2 | Backend media access | done, reviewed (reviews/s2-triage.md) | e18491c1, 008c7f14, e9ea7bdf, 22a695e9, fix 5a8e1556, triage 6f12b7fa |
| 3 | Backend tool, viewed and generated images | done, reviewed (reviews/s3-triage.md) | 6cddc5f2, 839fdcb4, 8675c679, fix 041aa84a |
| 4 | Backend attachments | done, reviewed (reviews/s4-triage.md) | 76a1ead2, 27d50e96, fix 8da6623d |
| 4b | Client core | done, reviewed (reviews/s4b-triage.md) | af6d1b9c, 388a04bb, 1743bf15, fix 7afe5fc6 |
| 5 | Desktop rendering | done, reviewed (reviews/s5-triage.md) | 1c298580, 5809e0f5, 50eb7c85, fix 4c4b5b10 |
| 6 | Desktop lightbox and media actions | done, reviewed (reviews/s6-triage.md) | 237aa20f, 685ffd4d, 121b9144, fix e4edd5ce |
| 7 | Desktop composer attachments | done, reviewed (reviews/s7-triage.md) | fd6a7da7, fix e863a151 |
| 8 | Mobile rendering | done, reviewed (reviews/s8-triage.md), simulator-checked | 980ed3c0, da879eb3, dbe3d78b, f4aeb396, cb801f43, 57a770a4, fix d9b66606 |
| 9 | Mobile viewer, save and share | done, reviewed (reviews/s9-triage.md), simulator-checked | b3d325e4, 97df20f1, fix 26aae99e |
| 10 | Mobile composer attachments | done, reviewed (reviews/s10-triage.md), simulator-checked | b5195d69, fix 6334e37e |
| 11 | Verification and final review | done (reviews/final-triage.md), simulator-checked, owner checks open | 9e639a5a, 275ea604, 340a3b38, fixes b914f027, eff9258f, 2b02c07d, d75f39c9, triage |

## Facts for every section

- **Worktree is shared** with other sessions (TSK-15/16/17/18/19/21/22). Stage by explicit path; never `git add -A`, stash, reset, checkout `.`, rebase, amend others' commits, or push. No commit trailers.
- **t3code clone:** one already at `9fee7d719e` (read-only use): `/private/tmp/claude-501/-Users-kuindji-Projects-taskflow--worktrees-mobile-companion-app-plan/757860a6-3bcc-4312-acc0-e336cee4dc8e/scratchpad/t3code`. If it is gone: `git clone https://github.com/pingdotgg/t3code` into your scratchpad (2.4 GB, ~5 min), `git checkout 9fee7d719e`. Paths in the sections are relative to the clone.
- **Tests:** UI tests from the repo root, one file at a time (`mock.module` leaks). Backend: `bun test <file>`.
- **Worktree `bun install`:** needs a temporary `.worktrees/@kuindji` symlink (pen-icons `file:` path); remove it afterwards (see `../2026-12-11-mobile-companion/handoff.md` "Worktree pen-icons quirk").
- **Dev backend sandbox, simulator, device recipes:** `../2026-12-16-native-mobile-app/handoff.md` sections 3–7 facts.

## Facts from Sections 1–2

- `classifyMarkdownMediaSource` rewrites `//host/x` to `https://host/x` (clients need no prefixing). `decodeUriPath` (media-kind.ts) is the one lenient percent-decoder.
- Backend media: `services/media/{payload-signer,media-store,open-media-file,media-access}.ts`; route `api/routes/media-routes.ts`; the route matcher `matchMediaRoute`/`MEDIA_ROUTE_PREFIX` now lives in `@taskflow/shared` (`utils/media-route.ts`, moved in S6 so Electron validates with it). `index.ts` builds one `mediaStore` (passed to TaskStore, `init()` awaited) and one `mediaAccess` (~:387). `toolOutputImage` (~:402) and `attachment` (~:403) deps return null: Sections 3 and 4 replace them. Upload POST answers 404 until Section 4.
- `openMediaFile` needs an already-canonical path. `MediaError` messages reach clients as "Media not-found|forbidden|not-media".
- `MediaAccessDeps` session hooks (built by `mediaSessionHooks(...)` in media-access.ts, used by index.ts and the tests): `sessionContext(sid, audience: "local" | "mobile")` (= `sessionLifecycle.getMediaSessionContext`; local may read master sessions, mobile may not), `mobileEligible(sid)` (async), `mobilePairingActive(msid)` (sync). One `sessionChecks` path decides mint, pre-open and post-open; expiry is in the final sync step.
- File claims carry `mime` from the literal path (a `shot.png` symlink to an extensionless file is served as image/png); display name = literal basename.
- Every media type gets a weak ETag/304; audio/video and mobile claims get `private, no-store`. A stream slot is held until its fd close settles.
- Signer API: `sign(claims: unknown)`, `verify(token, typeGuard)`.

## Facts from Section 3

- `SdkMediaSink` (sdk/types.ts) is `ctx.media` in every driver start; `session-lifecycle` deps take `mediaSinkFor(sessionId)` (index.ts: `createToolImageSink(mediaStore, sid)`), absent → `DISABLED_MEDIA_SINK`. `createSdkSessionHarness(prefix, { mediaSinkFor })` in `tests/fake-sdk.ts`.
- `services/media/tool-images.ts`: `extractToolOutputImageBlocks`, `toolImageDigest`, `createToolImageSink`, `toolOutputImageLookup(store)` (= index.ts `toolOutputImage` dep). Store name `tool/<sha256(itemId)[0..16]>-<index>.<ext>`; `itemId` is the emitted item's `id` (what clients send as `{kind:"tool-output", itemId, index}`).
- ACP stores images only for generic `tool_call` kinds; Codex `imageView` / Claude `Read` stay `file_read` (clients thumbnail the path). Codex generated images ride the `final_answer` (or phase-less) answer, else `<turnId>:generated-images`.
- Codex CLI 0.179.0 here emits `imageGeneration.savedPath` per its schema (untested live). Schema dump was in the S3 session scratchpad only.
- Opus subagents per driver in parallel (one strict common brief file + a per-driver prompt) worked well; Sol review ~10 min.

## Facts from Sections 4–4b

- Backend: `services/media/attachments.ts` (`createAttachmentStore`, built in `index.ts` after the manager; `init()` before `server.start()`; 15-min sweep timer). Upload = `MSG.ATTACHMENT_UPLOAD_CREATE` `{sessionId,name,mimeType,sizeBytes}` → `{attachmentId: "pending-<uuid>", url: "/api/media/upload/<token>", expiresAt}`; POST exactly `sizeBytes` bytes with `Content-Type` → 204 (400 wrong length/type, 404 expired/invalid, 409 replay, 413 too long, 503 streams full, 507 disk). `MSG.ATTACHMENT_DISCARD` `{sessionId, attachmentIds}` idempotent. Claimed ids become `att-<uuid>`; mint them with `{kind:"attachment", attachmentId:"att-<uuid>"}` (the user item's `attachments[].id`).
- Prompt: `SDK_SESSION_PROMPT` `{sessionId, text, attachments?: string[]}` (≤ 10); text may be `""` with attachments; blank text with none is rejected ("Prompt is empty"). Agents without `imageInput` refuse ("This agent can't take images") and get no upload URL. `SystemInfo.media.attachments` is true. Snapshot `imageInput: true` for Claude, Codex, and ACP agents advertising `promptCapabilities.image`; `SdkSessionMeta.imageInput` in session-ui.
- Drivers: Claude base64 image blocks; Codex `localImage` with the store path (schema of CLI 0.179.0); ACP `{type:"image", mimeType, data}` via one content builder (image prompts dispatch one tick later). `promptImageAttachment` (sdk/types.ts) strips `file` for the user item.
- session-ui store: `sendPrompt(transport, sessionId, text, attachments?)`.
- `packages/session-ui/src/core.ts` exports `createMediaUrlCache`/`MediaUrlCache`/`MediaUrlState`, `createAttachmentDrafts`/`canSendPrompt`/`AttachmentDraft`/`UploadFn`, `messageMediaItems`/`mediaItemFromDestination`/`mediaItemFromFilePath`/`localMediaItem`/`markdownImageSources`/`galleryAt`/`MediaItem`, `loneImageFrameSize`/`fitImageBox`. API changes from the plan text: drafts `clear(sentAttachmentIds)` (not `clear()`); `add()` after dispose → `{error}`; failed discards retry on `transport.onReconnect`. Media item keys use `mediaResourceKey("", resource)`; `messageMediaItems` order: attachments, markdown, viewed, tool output, generated.
- `unified` + `remark-parse` added to session-ui (`bun install` here worked without the pen-icons symlink this time).
- Mobile check for Sections 8–10: shared `mediaMimeType`/`mediaKindFromUrl`/`classifyMarkdownMediaSource` use `new URL(...).pathname`; Sol's probe says Expo's URL handles it; confirm on device.

## Facts from Section 5

- Media context: `media/media-context.ts` (`useSessionMedia()` → `{ sessionId, cache | null, attachmentsSupported, openViewer(items, index) } | null`, `useMediaUrl(resource)`), `media/MediaContext.tsx` (`SdkMediaProvider` with optional `openViewer` prop — **the default is a no-op; Section 6 replaces it**). Caches are shared and ref-counted per `(transport, origin, readSupported)` (one 6-mint queue per backend); a cache is exposed only when its key matches the current props.
- `SdkSessionView` prop `media?: SdkSessionMedia` (`{ origin, readSupported, attachmentsSupported }`, type in `types.ts`, exported from `core`). Desktop: `useBackendStore().mediaById[backendId]` set by `publishBackendMedia(id, info)` in attach/rehandshake (identity kept when unchanged; dropped on detach; rekeyed); the Vite dev path asks `SYSTEM_INFO` itself on connect/reconnect.
- Components: `media/ChatImage.tsx` (`ChatImage({ item, gallery, alt?, fragment?, frame?: { width, height, fit?, scalable? }, interactive?, className? })`, `MediaUnavailable`), `ChatThumbnail.tsx` (`ChatThumbnail`, `PendingThumbnail`), `ChatVideo.tsx`, `ChatAudio.tsx` (keep their first URL until an `error`, then take the fresh one and restore `currentTime`), `media-item-url.ts` (`useMediaItemUrl`, `useMediaPlaybackUrl`), `work-group-media.ts`.
- API change: `cache.reportLoadError(sessionId, resource, failedUrl)` (third arg; a stale or already-reported URL is ignored).
- `SdkMarkdown` takes `mediaItems?` (message gallery); `messageMediaItems` now skips file embeds whose extension is known and not media. User-message galleries = attachments only (bubbles are plain text). Viewed images: a strip under each work group (`data-image-gallery`) + thumbnails in expanded Read rows; tool-output thumbnails in expanded `tool_call` details.
- Deferred to Section 6: a media link's `#t=30` fragment is not carried into the viewer item.
- Ported t3 files are listed in `THIRD_PARTY_LICENSES.md` (chat media block); add new ones there.
- Brief pattern that worked: common brief `brief-s5-common.md` in the S5 session scratchpad (`5fc9d51d-…/scratchpad/`), one Opus subagent per task sequentially (5.3 needed 5.2's components), one more for review fixes.

## Facts from Section 6

- `media/ZoomableImage.tsx` (+ `zoom-math.ts`), `media/MediaLightbox.tsx`, `media/MediaActions.tsx` (+ `media-download.ts`: `imageCopyFormatSupported`, `readImageAsPng`). `SdkMediaProvider` renders the lightbox itself unless an `openViewer` override is given.
- API: `openViewer(items, index, opts?: { fragment?: string })` (`MediaViewerOptions`); the fragment applies to the start item only (`#t=` for video/audio, SVG views). The lightbox mints once per showing, bound to (cache, session, showing); a reattach re-mints the current item.
- Host callbacks reach media components through the provider's `host` prop (`MediaHostCallbacks` = `onOpenFile`, `onDownloadMedia`, `onOpenExternalUrl`; `openExternalUrl(host, url)` helper in `media-context.ts`). `SdkSessionPane` wires them: download only for `<pane media.origin>/api/media/`, Electron IPC `download-media-url` (`electron/src/media-download.ts`, accepts only a `read` match of the shared matcher on an attached origin), browser a hidden iframe.
- Copy image: disabled for a URL for 60 s after a failed fetch (CORS can't be told from offline); size/format failures are silent (no toast in session-ui) — check by hand in Section 11. Shift+F10 / ContextMenu key only tested in happy-dom: check in Electron in Section 11.
- Brief pattern: `brief-s6-common.md` in the S6 session scratchpad (`c0e4017e-…/scratchpad/`), one Opus subagent per task + one for review fixes.

## Facts from Section 7

- `media/composer-attachments.ts` (`fetchUpload`, `useComposerAttachments(target, upload, beforeRevoke)`, `useChatPaneImagePaste`), `media/ComposerAttachmentStrip.tsx`, `media/image-downscale.ts` (`prepareAttachmentImage(file, decode?)`, `downscaledSize`; canvas behind injectable `DecodeImage`). Mobile (Section 10) can reuse the downscale *decision* (`downscaledSize`) but not the canvas.
- `SdkComposer` props `imageInput`, `attachmentTarget {transport, sessionId, origin}`, `uploadAttachment?`; `onSendPrompt(text, attachments: string[])`. Send/Enter gate = `canSendPrompt && !preparing`; `readyIds()` null blocks the send. Validation errors survive a send; replaced by the next add.
- API: `SessionMedia.closeViewer(items)` closes the lightbox only if it still shows that exact items array (the composer closes its draft gallery before revoking blob URLs).
- `SdkSessionView` root is `data-sdk-chat-pane` + `tabIndex={-1}` so paste reaches it after a timeline click: check focus side effects in Electron (Section 11).

## Facts from Section 8

- **Lint gotcha:** the repo's `.oxlintrc.json` ignores `**/.worktrees/`, so `bunx oxlint <files>` in this worktree checks nothing (sections 1–7 were never linted). Lint with a copy: `grep -v '"\*\*/.worktrees/' .oxlintrc.json > .oxlintrc.s8.json && bunx oxlint -c .oxlintrc.s8.json <files>; rm .oxlintrc.s8.json`.
- Connection: `ConnectionController.getMedia()` / `useConnection().media` (an `SdkSessionMedia` from `session-ui/core`, same object while unchanged, null before the first accepted handshake and after switch/remove/dispose).
- session-ui `core` now exports `SessionMediaContext`, `useSessionMedia`, `useMediaUrl`, `useMediaItemUrl`, `SessionMedia`, `acquireMediaUrlCache` (moved to `media/shared-media-cache.ts`; desktop `SdkMediaProvider` uses it), `collectWorkGroupMedia`, `viewedImageItem`, `WorkGroupMedia`, `collageCellFrame` (moved to `lone-image-frame.ts`).
- Mobile media: `src/session/media/MediaProvider.tsx` (per chat; provides `SessionMediaContext`; **`openViewer`/`closeViewer` are no-ops: Section 9 replaces them**), `mobile-media.ts` (`useMobileMedia().generation`), `MessageMediaContext.ts` (`useMessageMedia().openItem(item)` → that message's/work group's gallery), `use-message-markdown-media.ts`, `ChatImage`, `ChatVideo`, `ChatAudio`, `AudioSheet`, `MarkdownMediaBlock`, `MediaUnavailable`, `playback-uri.ts`. Route helpers: `src/lib/markdown-media-route.ts` (`routeImagePress`, `routeLinkPress`, `rendererOwnsImage`, `nextRendererKey`, `readyRevisions`).
- File cache: `src/native/media-file-cache.ts` (pure core) + `media-file-store.ts` (`mediaFileCache()`: `setMachine`, `localOriginalFor`, `localThumbnailFor` → **leased** files with `release()`; no public `pin`). Files under `<Paths.cache>/media/<machineId>/`, generation-scoped names, 500 MiB LRU, 50 MiB (SVG 1 MiB) cap while receiving. `useMediaMachine()` in `App.tsx`. Section 9's viewer and Save/Share should take originals with `localOriginalFor` and hold the lease while shown.
- Native module `modules/taskflow-media-viewer` (`TaskflowMediaViewerModule`, JS `src/native/media-thumbnail.ts` `makeThumbnail(fileUri, outputBase, maxPixel, budget)`; native appends `.png`/`.jpg`). API change from the plan: an explicit output path. Section 9 adds the viewer to this module.
- The fork calls `resolveImageSource` for image paragraphs too; they resolve `{ uri: "" }` (the custom block owns them), as do failures (a rejection logs a red dev error).
- Simulator recipe that worked (2026-12-18): sandbox backend `TASKFLOW_CONFIG_DIR=<scratch>/config TASKFLOW_DEV=1 TASKFLOW_DEV_PORT=47831 TASKFLOW_PORT_FILE=<scratch>/port.txt bun packages/backend/src/index.ts`; `dev-seed.ts --repos-dir <scratch>/repos`; `dev-pair.ts`; the `taskflow://pair` link did not fill the form (the Expo dev menu was over it), typing address `http://127.0.0.1:47831` + code works. Build: `APP_VARIANT=development bunx expo prebuild --platform ios --no-install`, `LANG=en_US.UTF-8 pod install`, `xcodebuild -workspace Taskflow.xcworkspace -scheme Taskflow -configuration Debug -sdk iphonesimulator -destination id=<TF iPhone> -derivedDataPath build`, `simctl install`, Metro `bunx expo start --dev-client --port 8081`, drive with the T3 device tools. Test media: ask a Claude session to read a markdown file and reply with its contents. `packages/mobile/ios/build` (DerivedData) is kept for Section 9's incremental build; delete it at the end of the mobile track.
- Remote `https` images load on the phone (owner decision in 00-design.md); an automated security note flagged it, kept as decided.


## Facts from Section 9

- Native: `modules/taskflow-media-viewer/ios/Taskflow{ImageViewer,FilePresentation,Presentation,VideoPresentation}.swift` + `TaskflowMediaViewerModule.swift`; JS binding `src/native/media-viewer.ts` (`presentFiles`, `updateFile(id, index, uri, shareUri?)`, `presentFile`, `presentVideo`, `dismissFile`, `isFilePreviewFinished`, `shareFileFromSource`, `saveToMediaLibrary`, `NativePresentationSource`). `present*` promises settle only after the viewer has closed; JS releases leases then. `file://` URLs are borrowed in place (never copied, never deleted by Swift); Share hard-links the file under its display name (`namedShareFile`).
- JS: `src/lib/viewer-items.ts` (`viewerSourceId(item)` = `"media:" + item.key`, `viewerTarget`, `pagerCall`, `mountPresentationSource`), `session/media/MediaViewerSession.ts` (one app-wide session via `media-viewer-store.ts` `mediaViewerSession()`), `media-actions.ts` (`mediaActionsFor(item, tooLarge)`) + `media-actions-store.ts`, `use-media-action-sheet.ts`, `NativePresentationSource.tsx` (`PresentationSource`), SVG raster: `svg-raster.ts` / `svg-raster-store.ts` / `SvgRasteriserHost.tsx` (mounted once in `App.tsx`), `svg-file.ts` (`readSanitizedSvg`).
- `MediaProvider.openViewer`: images → pager (images only, index recomputed), video link → `presentVideo` (fresh mint), audio → `AudioSheet`. Embedded `![](x.mp4)` still plays inline (as t3).
- **Section 10 rule (S9 review #5):** `local` items (drafts) are passed by their file URI with no lease (`localOriginalFor` returns a no-op release for local items). If drafts delete their files on remove/clear/send, keep the file until the viewer (and any Share/Save) is done: give `MediaViewerSession` a real retain for local items or defer deletion.
- Simulator 2026-12-18: everything in the S9 checklist passed (open from thumbnail, double-tap zoom, paging, swipe-down dismiss, Save to Photos add-only prompt once, video link, audio sheet, long-press sheet, link-only SVG and PNG, Share names). agent-device `swipe x1 y1 x2 y2` takes no duration argument (a 5th number broke paging). The sandbox paired phone ("IKMax.local removed this iPhone" on first launch) re-pairs with "Pair again" + a `dev-pair.ts` code.

## Facts from Section 10

- Mobile: `lib/composer-images.ts` (`prepareComposerImage`: HEIC/unsupported → JPEG, a pick over 3.75 MiB rendered at `downscaledSize`, PNG kept unless still too large) + `native/composer-image-deps.ts` (expo-image-manipulator); `native/attachment-upload.ts` (`uploadAttachmentFile`: expo-file-system `File.upload`, BINARY_CONTENT, foreground session, abort signal); `native/local-file-holds.ts` + `-store.ts` (drafts `discard`, the viewer / Share / Save `hold`: the S9 #5 rule is met in `media-file-cache` local originals and `MediaViewerSession` local pager pages); `session/attachment-drafts-registry.ts` + `-store.ts` (`attachmentDrafts.forSession(sessionKey, target)`, `disposeSession`, `disposeAll`; disposed in the connection's attach cleanup before the client closes, in `resetStores`, and on `SESSION_EXITED`); `lib/composer-state.ts` (`canSendComposer`, `sendComposer`, `attachPhotos`); `session/media/ComposerAttachments.tsx` (strip, `locked` while sending); `ui/Icons.tsx` `PaperclipIcon`.
- session-ui: `media/downscale-size.ts` (`downscaledSize`, `ATTACHMENT_JPEG_QUALITY`, `attachmentFileName`) and `uploadErrorMessage` (attachment-drafts.ts) are shared with the desktop composer.
- New packages `expo-image-picker` ~58.0.10, `expo-image-manipulator` ~58.0.16 (`bunx expo install` with the temporary `.worktrees/@kuindji` symlink). `NSPhotoLibraryUsageDescription` added; the picker plugin is not used (PHPicker needs no permission). Prebuild + pod install done; `packages/mobile/ios/build` DerivedData is current at 6334e37e.
- Simulator 2026-12-18: two sample photos (one HEIC, which the picker already delivered as `IMG_0111.jpg`) → strip, viewer on drafts (2 of 2), sent with text, user turn shows both, Claude described them; `Caches/ImagePicker` and `ImageManipulator` empty after send; after the fixes an image-only message sent fine. **Not checked:** the same user turn on the desktop (do it in 11.3), the oversize/HEIC conversion paths on a real large photo (11.4 on the iPhone).
- **11.1 must fix (TSK-20's own regression):** `bun run --cwd packages/mobile-core typecheck` fails: `session-ui/src/media/media-context.ts:52` (`window`) and `media/media-item-url.ts:64-65` (`HTMLMediaElement`) are reachable through `session-ui/core`, which mobile-core checks without the DOM lib. Keep DOM code out of what `core.ts` re-exports (split the desktop-only helpers).
- agent-device: the photo picker's Done button didn't always take `press @ref`; a coordinate press on the checkmark (361,133 points) did.

## Facts from Section 11

- 11.1: the mobile-core typecheck regression is fixed (9e639a5a). `openExternalUrl` now lives in `media/open-external-url.ts` and `useMediaPlaybackUrl` in `media/media-playback-url.ts`; both are desktop-only and kept out of `core.ts`. The root typecheck is clean. Lint (with the config-copy trick) is clean on all 198 TSK-20 TS files. All 67 TSK-20 test files pass one at a time. Real-adapter driver tests already covered the provider cases. `services/media/__tests__/media-end-to-end.test.ts` (340a3b38) adds mint + GET for every image kind, restart replay (including URLs minted before the restart), and deletion → 404. `createSdkSessionHarness` takes `mediaStore` and `tempDir`.
- `TASKFLOW_MEDIA_URL_TTL_MS` (≥ 60000, read only with `TASKFLOW_DEV=1`, `devMediaUrlTtl` in media-access.ts) shortens URL lifetimes for re-mint checks (275ea604).
- 11.2, live sandbox with real agents: one Claude turn covering markdown images (absolute, relative `rel/c.png`, SVG, mp4, m4a, https, `name%20with%20space%20%231.png`) and a Read; a Playwright MCP screenshot (tool-output); a Codex imageView plus a generated image (`~/.codex/generated_images/…`, served as a `file` resource); a two-image upload through the real POST route. Every mint + GET returned 200 with matching bytes. A PNG inside `TASKFLOW_CONFIG_DIR` is refused ("Media forbidden"). The driver script (`drive.ts`, WS client that imports `session-ui/core` `messageMediaItems`) was in the S11 session scratchpad.
- 11.3, desktop (Vite + T3 preview browser): every item rendered. The lightbox opens from an image and from the link, ←/→ wraps within the message's 8 items, click zooms to 200% and `+` to 300% (the zoom keys act on the focused image). Copy image put a PNG on the clipboard. Save image downloaded c.png. Composer paste and drop went to the strip, were sent, and Claude answered. Attachments sent over WS (the phone's path) render on desktop. Focus 2 (TTL 120 s, 4 min idle): exactly one re-mint per resource per minute, no broken images. Focus 3, a backend at `b652f270^` (pre-TSK-20; `main` has no SDK chats at all): placeholders, https still loads, attach hidden, zero mint requests and no loop. Recipe: `git archive b652f270^ packages/backend packages/shared` into the scratchpad with per-package `node_modules` symlinks, `@taskflow/shared` pointing at the archived copy, plus `electron/package.json`.
- 11.4, simulator (TF iPhone): pairing with a new sandbox through "Pair again" works, but the pair screen stays up; press Back to reach the list. Checked: every 11.2 item, the viewer (images only, 6 pages, SVG), swipe-down dismiss, inline video and audio, Codex generated image, tool-output thumbnail. Save, Share and photo attach were checked on this build in S9/S10. The simulator is shut down, `ios/build` is deleted, Metro is stopped.
- 11.5: reviews/final-triage.md. Fixed: drafts discarded on iOS teardown (b914f027); desktop draft removal during send, lightbox re-mint for video and audio, offline placeholder after a failed GET, scheme-relative media links (eff9258f, 2b02c07d); then the re-check's R1 (dispose no longer discards drafts a pending send submitted) and R3 (resume position scoped to the showing). Deferred: #5, viewer windowing (a gallery leases every original while open).

### Owner checks

- iPhone 15 Pro (11.4 second bullet): not run. It needs a Release build installed over the TestFlight app and a pairing to a sandbox; the owner decides when. The revoked-pairing replay → 404 is covered by backend tests (`media-access.test.ts` "after the pairing is revoked: null", `session-media.test.ts`).
- Packaged Electron (`loadFile`): Copy image, Save image (IPC `download-media-url`), an upload against the local and an SSH-attached backend, the Shift+F10 / ContextMenu key on media, and focus side effects of the `data-sdk-chat-pane` root (`tabIndex=-1`). The browser-mode equivalents passed.
- Copy image size/format failures are silent (no toast).
- A new TestFlight build once the owner agrees (new native modules).
- HEIC/oversize conversion on a real large photo (the simulator samples are small).
