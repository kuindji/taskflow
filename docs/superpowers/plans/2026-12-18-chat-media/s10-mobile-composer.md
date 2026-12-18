# Section 10: mobile composer image attachments

t3code sources (`apps/mobile/src`): `components/ComposerAttachmentStrip.tsx`, `lib/attachmentUpload.ts:135-145, 355-367` (raw-bytes POST with `Content-Type` via expo `File.upload`; png/jpeg/gif/webp only), `lib/composerImages.ts` (picker and HEIC → JPEG conversion before upload).

### Task 10.1: picker, upload and strip

**Files:**
- Modify: `packages/mobile/package.json` (`expo-image-picker`, `expo-image-manipulator` via `bunx expo install`), `app.config.*` (`NSPhotoLibraryUsageDescription: "Attach photos to chat messages."`, `NSCameraUsageDescription` already exists for the QR scanner — reuse, add camera capture only if the picker plugin requires its own string).
- Create: `packages/mobile/src/session/media/ComposerAttachments.tsx` (strip of 56 pt thumbnails, remove button, spinner / error badge; tap opens the viewer on the drafts), `src/native/attachment-upload.ts` (`upload(url, { uri }, mimeType, sizeBytes)` with `expo-file-system` `File` → `fetch(url, { method: "POST", body: file, headers: { "Content-Type": mimeType } })`; if `expo/fetch` won't stream a `File`, use `File.upload`-equivalent from the installed `expo-file-system` — check its docs through Context7).
- Modify: `session/Composer.tsx` (paperclip button → `launchImageLibraryAsync({ mediaTypes: ["images"], allowsMultipleSelection: true, selectionLimit: 10 })`; HEIC/HEIF results converted to JPEG with `expo-image-manipulator` before `add`), `session/session-ui-store.ts` (drafts live there, keyed by session, per the native-app handoff rule), `useSessionController.ts` (send `attachments`).

Reuse `createAttachmentDrafts` from `@taskflow/session-ui/core` (Section 7). The button shows only when the snapshot's `imageInput` is true and the machine's protocol is ≥ 2.

Tests: `composer-state` gains cases: Send disabled while a draft uploads; Send enabled with text empty but one ready image (t3 allows image-only prompts; the backend must accept `text: ""` with attachments — confirm in Section 4's manager and add that test there if missing).

- [ ] failing tests → implement → typecheck → simulator: pick two photos from the simulator's sample library (not the owner's library), send, see them in the user turn and in the desktop chat → commit `feat(mobile): attach photos to chat messages`.
