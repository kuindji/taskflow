# Section 3: Session UI Store & Queued Prompts Timeline Control

## Goal

Subscribe to `SDK_SESSION_QUEUE_CHANGED`, reconcile optimistic queued rows by `clientMessageId` and `queueRevision` without flicker or ghosts, store queued-edit state independently from normal drafts, harden the stream reducer with a `default:` branch, and build the `SdkQueuedPrompts` timeline footer component.

## Files to Touch

- `packages/ui/src/lib/sdk-transport.ts` (forward `MSG.SDK_SESSION_QUEUE_CHANGED` on desktop!)
- `packages/session-ui/src/types.ts`
- `packages/session-ui/src/store/sdk-session-store.ts`
- `packages/session-ui/src/store/sdk-session-store.test.ts`
- `packages/session-ui/src/components/SdkQueuedPrompts.tsx` (new)
- `packages/session-ui/src/components/SdkQueuedPrompts.test.tsx` (new)
- `packages/session-ui/src/components/SdkTimeline.tsx`
- `packages/session-ui/src/index.ts`

## Tasks

### 3.1 Store Types & State (`packages/session-ui/src/types.ts` & `sdk-session-store.ts`)

1. Add `activeSteering?: boolean` to `SdkSessionMeta`.
2. Add optimistic queued item & queued-edit state types:
   ```ts
   export interface SdkOptimisticQueuedPrompt {
       clientMessageId: string;
       text: string;
       /** Cloned object URLs owned by the optimistic row until reconciled or removed. */
       previewImages?: Array<{ id: string; name: string; previewUrl: string }>;
       createdAt: string;
       /** Set once RPC returns `disposition: "queued"`; clears as soon as `queueRevision >= ackRevision`. */
       ackRevision?: number;
   }

   export interface SdkQueuedEditDraft {
       promptId: string;
       promptRevision: number;
       editRevision: number;
       text: string;
       existingAttachments: SdkImageAttachment[];
       /** Snapshot of original text/attachments to detect whether user actually made edits if item disappears. */
       originalText: string;
       originalAttachmentIds: string[];
   }
   ```
3. Extend `SdkSessionState`:
   - `queuedPrompts: SdkQueuedPrompt[];` (default `[]`)
   - `queueHeld: boolean;` (default `false`)
   - `queueRevision: number;` (default `0`)
   - `optimisticQueuedPrompts: SdkOptimisticQueuedPrompt[];` (default `[]`)
4. Extend `SdkSessionStoreState`:
   - `queuedEditsBySession: Record<string, SdkQueuedEditDraft>;` (completely separate from `draftsBySession` so normal drafts and queued edits never clobber each other across session switches!)
   - Actions:
     - `beginQueuedEdit(key, prompt: SdkQueuedPrompt): void`
     - `updateQueuedEditText(key, text: string): void`
     - `removeQueuedEditAttachment(key, attachmentId: string): void`
     - `cancelQueuedEdit(key): void`
     - `clearQueuedEditIfMatch(key, promptId: string, editRevision: number): void`
     - `editQueuedPrompt(transport, payload: SdkSessionQueueEditPayload): Promise<void>`
     - `removeQueuedPrompt(transport, sessionId, promptId): Promise<void>`
     - `reorderQueuedPrompt(transport, sessionId, promptId, beforePromptId): Promise<void>`
     - `resumeQueue(transport, sessionId, promptId?): Promise<void>`
     - `promoteQueuedPrompt(transport, sessionId, promptId): Promise<void>`
5. **Desktop transport forwarding, safe reducer, and `SDK_SESSION_QUEUE_CHANGED` subscribe buffering**:
   - In `packages/ui/src/lib/sdk-transport.ts`: add `MSG.SDK_SESSION_QUEUE_CHANGED` to `SDK_STREAM_EVENT_TYPES` so desktop subscribers actually receive live queue updates! (Also verify mobile transport forwards all session events including `MSG.SDK_SESSION_QUEUE_CHANGED`.)
   - Add a `default:` branch to `applyEventToState` returning `{ ...state, lastSequence: sequence }` so future unknown stream events never return `undefined`.
   - Buffer incoming `MSG.SDK_SESSION_QUEUE_CHANGED` events on `SessionRuntime.pendingQueueEvents` while `runtime.syncing === true` (just like `pendingBuffer` for `SDK_SESSION_EVENT`!).
   - When `subscribe` finishes installing a snapshot or delta response (`installedGeneration`, `installedQueueRevision`), immediately replay any buffered `pendingQueueEvents` whose `generation === installedGeneration && revision > installedQueueRevision`, then clear `pendingQueueEvents`. That guarantees a queue update arriving mid-subscribe is never dropped before the new generation installs and never overwritten by an older subscribe reply!
   - When not syncing: apply `MSG.SDK_SESSION_QUEUE_CHANGED` if `event.generation === current.generation && event.revision >= current.queueRevision`. Update `queuedPrompts`, `queueHeld`, `queueRevision`, `snapshotMeta.activeSteering`, and prune reconciled `optimisticQueuedPrompts` (revoking owned preview URLs).
   - Also apply `queueState` on `SDK_SESSION_SUBSCRIBE` snapshot AND delta responses!
6. **Optimistic reconciliation in `sendPrompt`**:
   - Accept `(transport, sessionId, text, attachments, options?: { mode?: SdkPromptFollowUpMode; sessionKey?: string; clientMessageId?: string; previewImages?: Array<{ id: string; name: string; previewUrl: string }> })`.
   - Generate `clientMessageId = options?.clientMessageId ?? randomClientId()` when optimistic queueing applies (`sessionKey` provided AND session is running, held, or already has queued prompts, AND `mode !== "steer"`).
   - Append the `SdkOptimisticQueuedPrompt` immediately before calling `transport.sendRequest(MSG.SDK_SESSION_PROMPT, ...)`.
   - When the RPC resolves with `SdkSessionPromptResponse`:
     - If `disposition === "started" || disposition === "steered"`: remove optimistic row immediately (and revoke its preview URLs).
     - If `disposition === "queued"`:
       - If the session's current `queueRevision >= (response.queueRevision ?? 0)` OR `queuedPrompts` already contains `clientMessageId`: remove optimistic row immediately (either the server row is already shown, or it queued and already drained before reply — no ghost row!).
       - Otherwise record `ackRevision: response.queueRevision` on the optimistic row so it stays visible until `SDK_SESSION_QUEUE_CHANGED` catches up (no flicker to zero rows!).
   - On RPC error: remove the optimistic row and revoke its preview URLs.
   - Also revoke owned optimistic preview URLs in `forgetSession` and `clearBackend`.

### 3.2 `SdkQueuedPrompts` Component (`packages/session-ui/src/components/SdkQueuedPrompts.tsx`)

- Renders nothing when both `queuedPrompts` and `optimisticQueuedPrompts` are empty.
- Accessible `<section aria-label="N queued message(s)" data-sdk-queued-prompts="true">` with an `sr-only` `aria-live="polite"` announcement and an `<ol>` of right-aligned items (`items-end`).
- Deduplicates rendered rows: any `optimisticQueuedPrompts` entry whose `clientMessageId` already matches a server `queuedPrompt.clientMessageId` is skipped.
- **Dashed, unfilled bubble** (`max-w-[85%] rounded-2xl border border-dashed`):
  - Default: `border-muted-foreground/40 text-muted-foreground`.
  - Editing highlight: `border-accent/70 text-foreground`.
  - Shows full text (`whitespace-pre-wrap break-words`) and image thumbnails (claimed images via `SdkMediaProvider` / `useMediaUrl` with click-to-expand; optimistic items via their owned `previewUrl`).
- **Held & uncertain delivery indicators**:
  - When `queueHeld && !isRunning`, render a quiet right-aligned `"Queue paused"` label.
  - When an item has `deliveryState === "uncertain"`, render a clear warning pill (`"Delivery unconfirmed"`) on that bubble so the user knows to check the transcript before clicking Send now, Edit, or Remove.
- **Collapse > 3 rows**: shows the first 2 items + `"Show all N queued"` / `"Show fewer"` toggle (`onPointerDown={(e) => e.preventDefault()}` so composer keeps focus).
- **Per-item inline actions** (omitted when `readOnly`):
  - Optimistic item: clock icon + `"Saving"`.
  - Editing item: `"Editing in the composer"` + `"Cancel"` button.
  - Otherwise:
    - **Move up / Move down** buttons when `queuedPrompts.length > 1` (hover/focus-revealed on desktop, visible on touch).
    - **Send now** button when `canSendNow` (`!isRunning && queueHeld`) OR `canPromoteToSteer` (`isRunning && activeSteering && pendingRequestsCount === 0 && !queueHeld && !isSdkSlashCommandPrompt(item.text)`): up-arrow + `"Send now"` + keyboard shortcut hint (`⌘⇧↵` / `Ctrl+Shift+↵`) on the first item.
    - **Edit** button (pencil icon, tooltip `"Edit in the composer"`).
    - **Remove** button (X icon, tooltip `"Remove from queue"`).
- Row buttons disabled while a mutation on that `promptId` is in flight.

### 3.3 Render in `SdkTimeline` Footer (`packages/session-ui/src/components/SdkTimeline.tsx`)

- Add `footer?: ReactNode` prop to `SdkTimelineProps`, rendered inside the scrollable `max-w-3xl` column right after the last segment / minimal working indicator.
- Keep existing empty state only when `segments.length === 0 && !showMinimalWorking && !footer`.

## Tests

- `sdk-session-store.test.ts`:
  - Unknown `SdkStreamEvent` type preserves state and advances `lastSequence` (never returns `undefined`).
  - `SDK_SESSION_QUEUE_CHANGED` updates `queuedPrompts`, `queueHeld`, `queueRevision`, `activeSteering` and ignores stale revisions/generations.
  - Delta subscribe response hydrates `queueState`.
  - Optimistic reconciliation for all 3 races: event-before-reply (no duplicate), reply-before-event (no flicker), drained-before-reply (no ghost).
  - Independent `queuedEditsBySession` state does not touch `draftsBySession`.
- `SdkQueuedPrompts.test.tsx`: dashed bubble rendering, collapse > 3 rows, Send now visibility when held vs running with/without `activeSteering` vs slash commands vs pending requests, Edit/Cancel state, Move up/down boundaries, Remove, read-only mode.
