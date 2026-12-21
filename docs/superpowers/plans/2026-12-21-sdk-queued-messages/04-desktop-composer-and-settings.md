# Section 4: Desktop Composer, Edit-in-Composer, Shortcuts, and Settings

## Goal

Wire queued-message controls, fully independent edit-in-composer (text + attachments + combined budget), Queue/Steer/Resume/Save-edit composer icons and keyboard shortcuts, atomic Save-and-Send-now, and the Follow-up behavior setting in Desktop Settings.

## Files to Touch

- `packages/session-ui/src/media/attachment-drafts.ts`
- `packages/session-ui/src/media/composer-attachments.ts`
- `packages/session-ui/src/components/SdkSessionView.tsx`
- `packages/session-ui/src/components/SdkComposer.tsx`
- `packages/session-ui/src/components/SdkSessionView.test.tsx`
- `packages/session-ui/src/components/SdkComposer.test.tsx`
- `packages/ui/src/components/workspace/SdkSessionPane.tsx`
- `packages/ui/src/components/settings/SettingsModal.tsx`
- `packages/ui/src/components/settings/sections/DefaultsSection.tsx`

## Tasks

### 4.1 Combined Attachment Budget in Attachment Drafts (`attachment-drafts.ts`, `composer-attachments.ts`)

1. Allow `createAttachmentDrafts` / `useComposerAttachments` to accept optional `reservedBudget?: { count: number; bytes: number }` (updated reactively from `editingQueued.existingAttachments`).
2. Enforce `reservedBudget.count + entries.length >= MEDIA_LIMITS.maxAttachments` and `reservedBudget.bytes + total > MEDIA_LIMITS.maxAttachmentBytesPerMessage` before uploading a new image during queued-message editing.
3. Add a helper on `useComposerAttachments` to snapshot local thumbnail preview URLs (`Blob` -> cloned `URL.createObjectURL`) for optimistic queued rows before `clearSent` revokes the composer draft's own preview URLs (fixing thumbnail breakage when optimistic rows outlive `clearSent`).

### 4.2 `SdkSessionView` Queue & Edit Orchestration (`SdkSessionView.tsx`)

1. Accept `followUpBehavior?: SdkPromptFollowUpMode` (defaults to `"queue"`).
2. Read `queuedPrompts`, `queueHeld`, `optimisticQueuedPrompts`, `snapshotMeta.activeSteering`, and `queuedEdit = queuedEditsBySession[sessionKey]` from `useSdkSessionStore`.
3. **Independent normal draft vs. queued edit (preserving normal attachments!)**:
   - Normal draft text stays untouched in `draftsBySession[sessionKey]`.
   - Queued edit text & existing attachments live in `queuedEditsBySession[sessionKey]`.
   - Do **NOT** remount `SdkComposer` or unmount the normal draft's `useComposerAttachments` when entering edit mode! Inside `SdkComposer`, keep TWO independent attachment controllers mounted side-by-side:
     - `draftAttachments`: bound to `canAttach ? attachmentTarget : null` for the lifetime of the session, so normal draft pending uploads and previews stay completely alive while editing a queued prompt!
     - `editAttachments`: bound to `canAttach && editingQueued ? attachmentTarget : null`, reset/disposed when `editingQueued?.promptId` changes or exits edit mode, with `reservedBudget = { count: existingAttachments.length, bytes: sum(existingAttachments.sizeBytes) }` enforcing `MEDIA_LIMITS.maxAttachments` (10) and `MEDIA_LIMITS.maxAttachmentBytesPerMessage` (20 MiB)!
   - Switch active composer bindings (`activeAttachments = editingQueued ? editAttachments : draftAttachments`), so cancelling or finishing an edit returns directly to the intact normal draft and its pending uploads!
   - **External disappearance while editing**: in a `useEffect`, if `queuedEdit` is set and `queuedEdit.promptId` is no longer in `queuedPrompts` (dispatched or removed by another client):
     - Clear `queuedEditsBySession[sessionKey]` WITHOUT overwriting `draftsBySession[sessionKey]`.
     - If the user had modified the text from `originalText`, show a dismissible notice banner (`"That queued message already started; your edits weren't applied."`) with a `"Copy edited text"` button so nothing is lost and the normal draft stays untouched!
4. **Save edit (and atomic Save-and-Steer)**:
   - Capture `{ promptId, promptRevision, editRevision }` before calling `editQueuedPrompt`.
   - Call `editQueuedPrompt(transport, { sessionId, promptId, expectedRevision: promptRevision, text, keepAttachmentIds, attachments: newAttachmentIds, promote: shouldPromote })`.
   - On success, call `clearQueuedEditIfMatch(sessionKey, promptId, editRevision)` so a late reply never clobbers a newer edit or another session.
   - On error, surface error in `actionError` (preserving the edit draft if the item is still in the queue).
5. Render `<SdkQueuedPrompts ... />` inside `<SdkTimeline footer={...} />` (read-only when `readOnly` is true).
6. Wire `handleSendPrompt`, `handleResumeQueue`, `handlePromoteQueued`, `handleRemoveQueued`, `handleReorderQueued`.

### 4.3 `SdkComposer` Visuals, Attachment Editing, and Shortcuts (`SdkComposer.tsx`)

1. New optional props:
   - `followUpBehavior?: SdkPromptFollowUpMode;` (default `"queue"`)
   - `canSteer?: boolean;`
   - `queueHeld?: boolean;`
   - `hasQueuedPrompts?: boolean;`
   - `editingQueued?: { promptId: string; existingAttachments: SdkImageAttachment[] } | null;`
   - `onRemoveEditingAttachment?: (attachmentId: string) => void;`
   - `onCancelEditingQueued?: () => void;`
   - `onResumeQueue?: () => Promise<void> | void;`
   - `onPromoteFirstQueued?: () => Promise<void> | void;`
   - `onSendPrompt: (text: string, attachments: string[], opts?: { mode?: SdkPromptFollowUpMode; promote?: boolean; previewImages?: Array<{ id: string; name: string; previewUrl: string }> }) => Promise<void> | void;`
2. **Existing attachments strip during edit**:
   - Render `editingQueued.existingAttachments` thumbnails (resolved via `useMediaUrl` from `SdkMediaProvider`) with per-thumbnail remove (`X`) button alongside newly attached drafts from `editAttachments`.
   - Pass `{ count: existingAttachments.length, bytes: sum(existingAttachments.sizeBytes) }` into `editAttachments` (`useComposerAttachments`) so the `MEDIA_LIMITS.maxAttachments` (10) / 20 MiB budget is enforced across retained + new images.
   - Update `canSend` and `hasDraftContent` to include `existingAttachments.length > 0`.
3. **Editing bar**:
   - Compact strip inside/above capsule: `"Editing queued message"` + `"Cancel"` button.
4. **Smart primary button**:
   - `!isRunning && queueHeld && hasQueuedPrompts && !hasDraftContent && !editingQueued` -> **Resume** (`Play` icon, `aria-label="Resume queue"`).
   - `editingQueued` -> **Save** (`Check` icon, `aria-label="Save queued message"`).
   - `isRunning && hasDraftContent`:
     - Effective steer (`followUpBehavior === "steer" && canSteer && !isSdkSlashCommandPrompt(text)`) -> `CornerUpRight` icon (`aria-label="Steer"`).
     - Otherwise -> `ListPlus` icon (`aria-label="Queue message"`).
   - `!isRunning && hasDraftContent`:
     - `queueHeld && hasQueuedPrompts` -> `ListPlus` icon (`aria-label="Queue message"`).
     - Otherwise -> up-arrow `Send` icon.
5. **Keyboard shortcuts in `handleKeyDown`**:
   - `Enter` (no Shift, no Mod): send with default mode (or save edit).
   - `Mod+Enter` (`metaKey` on Mac, `ctrlKey` on non-Mac, no Shift): when running + `canSteer` + `hasDraftContent`, invert default mode (`queue` <-> `steer`); when editing + `canSteer`, save & promote atomically (`promote: true`).
   - `Mod+Shift+Enter`: when `hasQueuedPrompts && !editingQueued`, call `onPromoteFirstQueued?.()`.
   - `Escape`: if `editingQueued`, call `onCancelEditingQueued?.()` (takes precedence over `interruptOnEscape`).

### 4.4 Desktop Pane & Settings (`SdkSessionPane.tsx`, `SettingsModal.tsx`, `DefaultsSection.tsx`)

1. In `SdkSessionPane.tsx`: pass `followUpBehavior={chatSettings?.followUpBehavior ?? "queue"}` to `<SdkSessionView />`.
2. In `SettingsModal.tsx` & `DefaultsSection.tsx`: add "Follow-up behavior" `<SettingRow>` right below "Hide agent work details":
   - `<Select>` options: `queue` ("Queue — wait for current turn") and `steer` ("Steer — send into active turn when supported").
   - Hint: "When you send a message while an SDK agent is working. Use ⌘↵ / Ctrl+↵ to switch for a single message."

## Tests

- `SdkComposer.test.tsx`: icons & aria-labels for Queue, Steer, Resume, Save edit; `Mod+Enter` inversion; `Mod+Shift+Enter` promote first queued; `Escape` cancels edit before interrupting; combined attachment count & byte cap during edit; cloned optimistic preview URLs survive `clearSent`.
- `SdkSessionView.test.tsx`: sending while running shows optimistic bubble then server bubble; Stop holds queue and shows Resume; Edit keeps normal draft & normal attachments untouched; external dispatch while editing keeps normal draft intact and offers copy of edited text; atomic save+promote on `Mod+Enter`.
