# Section 3: desktop

## Task 3.1: Storage and wiring

**Files:**
- Create: `packages/ui/src/lib/draft-sync.ts` (`startDraftSync(): () => void`, `chatLeft(backendId: string, sessionId: string): void`)
- Modify: `packages/ui/src/lib/draft-persistence.ts`, `packages/ui/src/lib/draft-eviction.ts`, `packages/ui/src/index.tsx`
- Test: `packages/ui/src/lib/draft-sync.test.ts`, `draft-persistence.test.ts`

**Interfaces, consumes:** `createDraftSync`, `DraftSyncRecord`, `SdkStoredDrafts.syncs`, `desktopSdkTransport`, `onBackendReady`, `onStatusChange`, `onEvent`.

**Rules**

- A text is stored as `taskflow.draft-synced.<sessionKey>` with `{ text, sync }` in one write, and written when either changes. `sync` is null as long as there is no record, e.g. with an older backend.
- An empty text whose clearing isn't confirmed is stored too. A confirmed empty one removes the entry.
- A change to an empty text is written at once, and `submitted` is removed from storage only in or after the write that no longer has the sent text. Otherwise a crash in between brings a part of it back.
- Texts under the old `taskflow.draft.` prefix are read as `sync: null` and removed once the new entry is written.
- `evictKeepingDrafts` keeps `draftSyncBySession` too.
- `draftOwner` in `draft-writes.ts` does the same as `parseSdkSessionKey` in `sdk-session-store.ts`: export that one from `core.ts` and use it instead.
- The device id is a random id in `localStorage` under `taskflow.draft-device`.
- `startDraftSync` runs after `startDraftPersistence`, whose restore is synchronous. `onBackendReady` calls `connected`, a lost connection `disconnected`, and `CHAT_DRAFT_CHANGED` `changed`.
- `onArrived` takes the sent images out of the stored draft images, also when the chat isn't open; reuse what `forgetSentImages` in `SdkSessionView` does.
- `dropGoneDrafts` stays: it goes by chats that don't exist any more, not by drafts.

- [ ] **Step 1: Write failing tests:** after a taken send, storage never holds the sent text without its `submitted` entry; text and record come back after a restart; an old-prefix draft is restored, sent on connect with `left: true`, and its old entry is gone; a cleared text that wasn't confirmed is still sent as a clearing after a restart; confirmed "abc" at 5 against a backend emptied at 6 ends empty after a restart, with no save; a message with an image whose answer was lost and that arrived leaves neither text nor image, with the chat closed on screen; detaching a machine keeps text and record and sends nothing.
- [ ] **Step 2:** `bun test packages/ui/src/lib/draft-sync.test.ts packages/ui/src/lib/draft-persistence.test.ts`. Expected: the new tests fail.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** They pass, and so do `packages/ui/src/lib/data-dir-change.test.ts` and `packages/ui/src/components/workspace/SdkSessionPane.drafts.test.tsx`, each in its own process.
- [ ] **Step 5:** Commit: `feat(ui): unsent texts follow between devices`

## Task 3.2: Leaving, the row, and interrupted chats

**Files:**
- Modify: `packages/ui/src/components/workspace/SdkSessionPane.tsx`, `packages/ui/src/components/sidebar/attention-rows.ts`, `packages/ui/src/components/sidebar/AttentionPopover.tsx`
- Create: `packages/ui/src/components/workspace/UnsentText.tsx`
- Test: `attention-rows.test.ts`, `AttentionPopover.test.tsx`, `SdkSessionPane.drafts.test.tsx`

**Rules**

- **Leaving:** an effect keyed only by `backendId` and `sessionId`, so a reconnect is not leaving. On cleanup, `chatLeft` runs in a zero-delay task, and only if no pane shows that chat by then: a tab moved to the other side remounts it. `pagehide` calls it at once for every shown chat. Losing the window's focus does nothing.
- **Rows:** `AttentionSources` gains `unsentSince: Record<string, string>`, keyed by `makeSdkSessionKey(backendId, sessionId)`. The popup reads `unsentSinceBySession`.
- An `unsent` row has `<PenIcon name="edit" />` in the place and size of the status dot, in the muted colour, and its reason text is muted like "your turn".
- **Interrupted chat:** with a non-blank draft, the banner of `SdkSessionPane` shows `UnsentText` under its text and above its buttons: the label "Unsent answer", the text (selectable, line breaks kept, at most 8 lines high, then scrolling), and the buttons "Copy" and "Clear". Clear calls `setDraft(key, "")`.

- [ ] **Step 1: Write failing tests:** an idle chat with an unsent answer is listed last, with "unsent answer" and the pencil; an interrupted one is listed; one on a machine that isn't live is not; switching to another tab reports the chat left, a remount in the same tick and a reconnect don't; an interrupted chat shows the text, Copy copies it, Clear empties the draft and removes the block; a blank draft shows no block.
- [ ] **Step 2:** Run the three files, one process each. Expected: the new tests fail.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** They pass; `bun run typecheck`, `bunx oxlint packages/ui` and `bun run build:ui` are clean.
- [ ] **Step 5:** Commit: `feat(ui): chats with an unsent answer are listed in Attention`
