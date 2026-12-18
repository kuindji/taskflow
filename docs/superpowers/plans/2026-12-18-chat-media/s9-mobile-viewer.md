# Section 9: mobile native viewer, save and share

t3code sources (`apps/mobile`): `modules/t3-native-controls/ios/T3NativeImageViewer.swift` (952 lines: opens on the thumbnail's pixels, downloads originals via `prepareFile`, ImageIO decode ≤4096 px of the current page and neighbours, GIF/APNG, SVG snapshot redraw, per-page zoom with double tap, paging with a 20 pt gap, swipe to dismiss past 120 pt or 800 pt/s, tap toggles chrome, Close / Save to Photos / Share / title / "n of m", keys Esc ← →, temp files deleted on close), `T3NativeFilePresentation.swift` (`prepareFile`, QuickLook for PDFs), `T3NativePresentation.swift` (`PresentationSource` registry and view, share popover anchor), `T3NativeVideoPresentation.swift` (AVPlayerViewController), `T3NativeControlsModule.swift:72-162, 358-385` (`presentFiles`, `updateFile`, `presentFile`, `presentVideo`, `dismissFile`, `isFilePreviewFinished`, `shareFileFromSource`, `saveToMediaLibrary`, `View(PresentationSource)`); JS: `src/components/ui/FilePreviewModal.tsx`, `FilePreviewSession.tsx` (freeze gallery at open, progressive gallery, fresh mint per item), `NativePresentation.tsx`, `lib/saveToMediaLibrary.ts`, `lib/shareFileFromSource.ios.ts`, `VideoPreviewModal.tsx`, `state/mediaActions.ts` (long-press actions).

Taskflow pattern for native modules: `packages/mobile/modules/taskflow-websocket` (Expo module, autolinked from `modules/`).

### Task 9.1: `taskflow-media-viewer` native module

**Files:**
- Extend: `packages/mobile/modules/taskflow-media-viewer/` (created in Section 8 with `makeThumbnail`; extend `ios/TaskflowMediaViewerModule.swift` and add `ios/TaskflowImageViewer.swift`, `ios/TaskflowFilePresentation.swift`, `ios/TaskflowPresentation.swift`, `ios/TaskflowVideoPresentation.swift`, podspec, `index.ts`), module name `TaskflowMediaViewer`.
- Modify: `app.config.*` (`NSPhotoLibraryAddUsageDescription: "Save images from chats to Photos."`), `THIRD_PARTY_LICENSES.md` (t3code section: list the ported Swift files).

Port with logic unchanged; rename `T3`/`t3` identifiers; drop what Taskflow does not use (Android, anything outside the functions listed above). Functions exposed keep the pinned Swift signatures (check `T3NativeControlsModule.swift:72-79, 82-163` before writing the binding; the TS binding mirrors them exactly): `presentFiles(uris, names, selectedIndex, sourceIds, id)`, `updateFile(id, index, uri | null)`, `presentFile(uri, name, sourceId, id)` (QuickLook), `presentVideo(uri, name, sourceId, id)`, `dismissFile(id)`, `isFilePreviewFinished(id)`, `shareFileFromSource(uri, name, sourceId)`, `saveToMediaLibrary(uri, mimeType, name)`; view `PresentationSource { identifier }`.

- [ ] Steps: port → `LANG=en_US.UTF-8` prebuild + simulator build (`bun run --cwd packages/mobile ios:sim`) compiles → commit `feat(mobile): native media viewer module (from t3code)`.

### Task 9.2: JS viewer session and wiring

**Consumes:** Section 4b `MediaItem`, `galleryAt`, `MediaUrlCache.mintFresh`; Section 8 `MediaProvider`, `ChatImage`, `localOriginalFor`.

**Files:**
- Create: `packages/mobile/src/session/media/viewer.ts` (JS binding, port of `FilePreviewModal.tsx` iOS path), `MediaViewerSession.ts` (port of `FilePreviewSession.tsx`: freezes the gallery at open, presents immediately with the thumbnails, **starts every image slot with a null URL** (the opening animation uses `sourceIds`, the thumbnail's pixels), then resolves each image item with Section 8's `localOriginalFor`, leases it from the cache for as long as the viewer is open, and sends the `file://` URI with `updateFile`; the Swift side must not copy local originals into its own temp dir (adapt `prepareFile`: a `file://` URL inside the app cache is used in place), so the 500 MiB budget covers everything. **Ownership:** each prepared file carries `owned: Bool`; the ported cleanup (`finish`, cancellation, replacement, decode failure — t3 `T3NativeImageViewer.swift:167` removes the file's parent directory) runs only for files Swift created itself; borrowed cache files are never deleted by Swift, and JS releases their leases when the viewer reports it finished; video items get a fresh signed URL from `mintFresh`), `NativePresentationSource.tsx`, `src/lib/viewer-items.ts` (pure: `MediaItem[]` → the native call's `uris`/`names`/`sourceIds`, direct `//` → `https:`; + test).
- Modify: `MediaProvider.tsx` (`openViewer(items, index)`: the native pager gets only the **image** items of the gallery, with the index recomputed; a tapped video item calls `presentVideo`, a tapped audio item opens the `AudioSheet`), `ChatImage.tsx` (wrap in `PresentationSource`, long press → action sheet), `AssistantText.tsx` block and native press paths.

Swift side keeps the limits in `00-design.md`. One adaptation to the port: `prepareFile` uses a `URLSessionDownloadDelegate` that cancels the task as soon as `totalBytesWritten` passes 50 MiB (it does not trust `Content-Length`), and every viewer close or `dismissFile` cancels outstanding downloads; past the limit (the page shows "Too large to preview" with Share), ImageIO thumbnail decode at ≤ 4096 px, animations ≤ 200 frames.

Long press (`ActionSheetIOS`, no new dependency): "Save to Photos" (png/jpeg/gif/webp/heic), "Share", "Copy path" (file resources, `expo-clipboard`), "Copy link" (direct). Save and Share use `localOriginalFor` (a local file, as the Swift helpers require) and keep it until the action completes; an item over 50 MiB offers only Copy path / Copy link. Video taps → `presentVideo`; audio plays inline; PDF links stay links.

Tests: `viewer-items.test.ts` — all image uris start null and are filled from leased originals; closing releases the leases; a simulator check dismisses the viewer (and forces a decode failure with a corrupt cached file) while another image from the same cache directory is still mounted, and that image stays; a message with an image, a video and an audio file: tapping the image opens a one-image pager, tapping the video calls `presentVideo`; three items map to three uris in order with stable source ids; resource items start as `null` uris (filled by `updateFile`); `//x/a.png` → `https://x/a.png`.

- [ ] failing tests → implement → typecheck → commit `feat(mobile): full-screen viewer with gallery, save and share`.

Simulator check (Section 11 repeats on the iPhone): open a video (`presentVideo`) and save a photo (`saveToMediaLibrary`); tap an image → viewer opens from the thumbnail, pinch and double-tap zoom, swipe between three images, swipe down dismisses, Save to Photos asks for add-only permission once.
