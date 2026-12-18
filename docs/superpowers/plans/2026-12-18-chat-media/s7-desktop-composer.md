# Section 7: desktop composer image attachments

t3code sources: `apps/web/src/components/chat/ComposerAttachmentStrip.tsx`, `packages/client-runtime/src/composerEditor/attachmentInsertion.ts`, the paste/drop handlers in `ChatView` (`8ffcbbac6a`: paste works while the composer is blurred).

**Consumes:** Section 4b `createAttachmentDrafts`, `canSendPrompt`; Section 4 `sendPrompt(text, attachments)` in the session store; Section 6 `openViewer`.

### Task 7.1: composer UI

**Files:** Modify `components/SdkComposer.tsx` (+ its test), `SdkSessionView.tsx` (`handleSendPrompt(text, attachments)` at `:172` passes ids to the store's `sendPrompt`; `imageInput` from `SdkSessionMeta`).

- The attach button, paste and drop exist only when the snapshot's `imageInput` is true and `mediaSupported` is true.
- `upload` = `fetch(url, { method: "POST", body: file, headers: { "Content-Type": mimeType }, signal })` (the route answers the CORS preflight). Attach is offered only when `SYSTEM_INFO.media.attachments` is true.
- Paperclip button (`accept="image/png,image/jpeg,image/gif,image/webp"`, multiple), paste of image files (also while the composer is blurred and the chat pane has focus), drop onto the composer; strip of 56 px thumbnails above the input with remove, spinner, and error badge with retry; validation errors from `add` show inline under the strip.
- Send button **and** Enter use `canSendPrompt`; after a successful send the drafts clear; thumbnails open the lightbox over the drafts (direct `blob:` items). Revoke object URLs on remove, clear and unmount; dispose drafts when the session or backend changes.

Tests: pasting a PNG adds a thumbnail and uploads through a fake `upload`; Enter with empty text and one ready image sends `{ text: "", attachments: [id] }`; Send and Enter are blocked while uploading; the button is hidden when `imageInput` is false; an invalid file shows the validation message.

- [ ] failing tests → implement → run `SdkComposer.test.tsx` alone → commit `feat(session-ui): attach images to SDK prompts`.

Manual (Section 11): upload from the packaged Electron app to a local backend and to an SSH-attached one.
