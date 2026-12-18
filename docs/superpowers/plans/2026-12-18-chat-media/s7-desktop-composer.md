# Section 7: desktop composer image attachments

t3code sources: `apps/web/src/components/chat/ComposerAttachmentStrip.tsx`, `packages/client-runtime/src/composerEditor/attachmentInsertion.ts`, `client-runtime/src/state/attachments.ts`, the paste/drop handlers in `ChatView` (`8ffcbbac6a`: paste works while the composer is blurred).

### Task 7.1: attachment draft state (DOM-free)

**Files:** Create `packages/session-ui/src/media/attachment-drafts.ts` (+ test); export from `core.ts` (mobile reuses it in Section 10).

**Produces:**
```ts
type AttachmentDraft = { localId: string; name: string; mimeType: string; sizeBytes: number; previewUrl: string;
  state: "uploading" | "ready" | "failed"; attachmentId?: string; error?: string };
createAttachmentDrafts(opts: { transport: SdkTransport; origin: string; sessionId: string;
  upload(url: string, body: Blob | { uri: string }, mimeType: string, sizeBytes: number): Promise<void> }): {
  add(file: { name; mimeType; sizeBytes; body; previewUrl }): string | { error: string };  // validates MEDIA_LIMITS / sendable types up front
  remove(localId: string): void; list(): AttachmentDraft[]; subscribe(l: () => void): () => void;
  readyIds(): string[] | null;   // null while any draft is uploading or failed
  clear(): void;
}
```
Tests: an 11th image → error "Up to 10 images per message"; a TIFF → error "PNG, JPEG, GIF or WebP only"; `readyIds` is null while uploading and the ids once all are ready; a failed upload keeps the draft with `failed` and its error.

- [ ] failing tests → implement → run → commit `feat(session-ui): composer attachment drafts`.

### Task 7.2: composer UI

**Files:** Modify `components/SdkComposer.tsx` (+ its test), `SdkSessionView.tsx` (prompt payload gains `attachments`; the attach button and paste/drop only when the snapshot's `imageInput` is true and the media cache is not `unsupported`).

UI: paperclip button (file picker, `accept="image/png,image/jpeg,image/gif,image/webp"`, multiple), paste of image files, drop onto the composer; a strip of 56 px thumbnails above the input with a remove button and an upload spinner or error badge; Send is disabled while `readyIds()` is null; after a successful send the drafts clear. Thumbnails open the lightbox (Section 6) as a gallery of the drafts. Revoke object URLs on remove and unmount. The sent message's images render through Section 5's attachment collage.

Tests: pasting a PNG adds a thumbnail and uploads through the fake `upload`; Send sends `{ text, attachments: [id] }`; Send is disabled while uploading; the button is hidden when `imageInput` is false.

- [ ] failing tests → implement → run `SdkComposer.test.tsx` alone → commit `feat(session-ui): attach images to SDK prompts`.
