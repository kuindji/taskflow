# Section 9: mobile native viewer, save and share

t3code sources (`apps/mobile`): `modules/t3-native-controls/ios/T3NativeImageViewer.swift` (952 lines: opens on the thumbnail's pixels, downloads originals via `prepareFile`, ImageIO decode ≤4096 px of the current page and neighbours, GIF/APNG, SVG snapshot redraw, per-page zoom with double tap, paging with a 20 pt gap, swipe to dismiss past 120 pt or 800 pt/s, tap toggles chrome, Close / Save to Photos / Share / title / "n of m", keys Esc ← →, temp files deleted on close), `T3NativeFilePresentation.swift` (`prepareFile`, QuickLook for PDFs), `T3NativePresentation.swift` (`PresentationSource` registry and view, share popover anchor), `T3NativeVideoPresentation.swift` (AVPlayerViewController), `T3NativeControlsModule.swift:72-162, 358-385` (`presentFiles`, `updateFile`, `presentFile`, `presentVideo`, `dismissFile`, `isFilePreviewFinished`, `shareFileFromSource`, `saveToMediaLibrary`, `View(PresentationSource)`); JS: `src/components/ui/FilePreviewModal.tsx`, `FilePreviewSession.tsx` (freeze gallery at open, progressive gallery, fresh mint per item), `NativePresentation.tsx`, `lib/saveToMediaLibrary.ts`, `lib/shareFileFromSource.ios.ts`, `VideoPreviewModal.tsx`, `state/mediaActions.ts` (long-press actions).

Taskflow pattern for native modules: `packages/mobile/modules/taskflow-websocket` (Expo module, autolinked from `modules/`).

### Task 9.1: `taskflow-media-viewer` native module

**Files:**
- Create: `packages/mobile/modules/taskflow-media-viewer/` (`expo-module.config.json`, `ios/TaskflowMediaViewerModule.swift`, `ios/TaskflowImageViewer.swift`, `ios/TaskflowFilePresentation.swift`, `ios/TaskflowPresentation.swift`, `ios/TaskflowVideoPresentation.swift`, podspec, `index.ts`), module name `TaskflowMediaViewer`.
- Modify: `app.config.*` (`NSPhotoLibraryAddUsageDescription: "Save images from chats to Photos."`), `THIRD_PARTY_LICENSES.md` (t3code section: list the ported Swift files).

Port with logic unchanged; rename `T3`/`t3` identifiers; drop what Taskflow does not use (Android, anything outside the functions listed above). Functions exposed: `presentFiles(uris, names, selectedIndex, sourceIds, id)`, `updateFile(id, index, uri | null)`, `presentFile(uri, name, sourceId, id)` (QuickLook), `presentVideo(uri, name, sourceId)`, `dismissFile(id)`, `isFilePreviewFinished(id)`, `shareFileFromSource(uri, name, sourceId)`, `saveToMediaLibrary(uri, name)`; view `PresentationSource { identifier }`.

- [ ] Steps: port → `LANG=en_US.UTF-8` prebuild + simulator build (`bun run --cwd packages/mobile ios:sim`) compiles → commit `feat(mobile): native media viewer module (from t3code)`.

### Task 9.2: JS viewer session and wiring

**Files:**
- Create: `packages/mobile/src/session/media/viewer.ts` (JS binding, port of `FilePreviewModal.tsx` iOS path), `MediaViewerSession.tsx` (port of `FilePreviewSession.tsx`), `media-gallery.ts` (pure: per-message gallery from markdown sources via `markdownImageSources`, attachments, viewed images; de-dupe by resource key; tapped item first-class; + test), `NativePresentationSource.tsx`.
- Modify: `MediaProvider.tsx` (`openViewer(item, gallery)`), `ChatImage.tsx` (wrap in `PresentationSource`, tap → viewer, long press → action sheet), `AssistantText.tsx` (`onImagePress`/media link → viewer with the message gallery).

Long press (`ActionSheetIOS`, no new dependency): "Save to Photos" (images: png/jpeg/gif/webp/heic only), "Share", "Copy path" (file resources, `expo-clipboard`), "Copy link" (direct). Each action mints a fresh URL first. Video taps → `presentVideo`; PDF links stay links (out of scope).

Tests: `media-gallery.test.ts` — three images in a message, tapping the second gives index 1 of 3; a duplicate source appears once; a direct and a file image of different keys both appear.

- [ ] failing tests → implement → typecheck → commit `feat(mobile): full-screen viewer with gallery, save and share`.

Simulator check (Section 11 repeats on the iPhone): tap an image → viewer opens from the thumbnail, pinch and double-tap zoom, swipe between three images, swipe down dismisses, Save to Photos asks for add-only permission once.
