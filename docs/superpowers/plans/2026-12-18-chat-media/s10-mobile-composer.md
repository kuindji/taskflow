# Section 10: mobile composer image attachments

t3code sources (`apps/mobile/src`): `components/ComposerAttachmentStrip.tsx`, `lib/attachmentUpload.ts:135-145, 355-367` (raw-bytes POST with `Content-Type`; png/jpeg/gif/webp only), `lib/composerImages.ts` (picker; HEIC → JPEG before upload).

**Consumes:** Section 4b `createAttachmentDrafts`, `canSendPrompt`; Section 8 `MediaProvider` (`media.supported`); Section 9 `openViewer`.

### Task 10.1: picker, upload and strip

**Files:**
- Modify: `packages/mobile/package.json` (`expo-image-picker`, `expo-image-manipulator` via `bunx expo install`), `app.config.ts` (`NSPhotoLibraryUsageDescription: "Attach photos to chat messages."`).
- Create: `src/session/media/ComposerAttachments.tsx` (56 pt thumbnails, remove, spinner, error badge with retry; tap opens the viewer on the drafts as `localMediaItem`s, never through the Markdown classifier), `src/native/attachment-upload.ts` (the `UploadFn`: POST the file's bytes with `Content-Type`; use the installed `expo-file-system` API for streaming a local file — look it up with Context7 before writing it).
- Modify: `session/Composer.tsx` (its `send` at `:97` returns early on empty text today: it must use `canSendPrompt` and pass the ready ids to the store's `sendPrompt(text, attachments)`; paperclip → `launchImageLibraryAsync({ mediaTypes: ["images"], allowsMultipleSelection: true, selectionLimit: 10 })`; HEIC/HEIF → JPEG and anything over 3.75 MiB → long side ≤ 2048 px with `expo-image-manipulator` before `add`), `session/session-ui-store.ts` (drafts per session key, per the native-app rule that per-session UI state lives there), `src/connection/app-connection.ts` (dispose every session's drafts where the stores are cleared on machine switch, `:212-220`), `src/lib/composer-state.ts` (send enablement from `canSendPrompt`).

The button shows only when `SdkSessionMeta.imageInput` is true and the connection's `media.attachments` is true. The `UploadFn` passes the `AbortSignal` to the transfer; a machine switch aborts it.

Tests: `composer-state.test.ts` — Send disabled while a draft uploads; enabled with empty text and one ready image; a component-level test that pressing Send with only an image calls `sendPrompt("", [id])` once; `session-ui-store` drafts cleared on machine switch.

- [ ] failing tests → implement → typecheck → simulator: pick two photos from the simulator's sample library (not the owner's), send, see them in the user turn on the phone and on the desktop → commit `feat(mobile): attach photos to chat messages`.
