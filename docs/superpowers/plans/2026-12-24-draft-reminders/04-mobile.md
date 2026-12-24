# Section 4: iPhone and iPad

## Task 4.1: Storage and wiring

**Files:**
- Create: `packages/mobile/src/lib/draft-storage.ts` (pure, with its storage passed in), `packages/mobile/src/native/draft-storage.ts` (AsyncStorage)
- Modify: `packages/mobile/src/connection/app-connection.ts` and where its dependencies are built, `packages/mobile/src/connection/useConnection` only if the engine has to be reached from there
- Test: `packages/mobile/src/lib/draft-storage.test.ts`, and a new `packages/mobile/src/connection/app-connection.drafts.test.ts` (there is no test file for `app-connection` yet)

**Interfaces**

- Consumes: `createDraftSync`, `restoreDrafts`, `mobileBackendId`.
- Produces:

```ts
interface StoredChatDraft {
    text: string;
    sync: DraftSyncRecord | null;
    /** A message whose answer didn't come. */
    submitted?: SdkSubmittedDraft;
    /** Epoch ms of the last write. */
    at: number;
}
interface DraftStorage {
    /** Puts the machine's stored drafts into the store under this connection's keys. */
    restore(machineId: string, backendId: string): Promise<void>;
    /** Follows the store for this connection; the returned function writes what is waiting and stops. */
    follow(machineId: string, backendId: string): () => void;
    /** Writes what is waiting now, e.g. when the app goes to the background. */
    flush(): Promise<void>;
}
```

**Rules**

- One AsyncStorage entry per chat, `taskflow.draft.<machineId>.<sessionId>`: session keys change with each connection. Export `SdkSubmittedDraft` from `core.ts` for this.
- Writes wait 300 ms and run one after the other. A submit that begins is written at once, as one entry with text and record: iOS can kill the app in the next moment. When it ends as taken, one write follows without the wait, after the composer has taken the sent text out (`onSent` runs after `endSubmit`); no entry may hold the sent text without `submitted`. Entries not written for 30 days are deleted by `restore`.
- An evicted chat isn't deleted from storage: `follow` stops before `resetStores` clears the backend. A chat that ended (`forgetEndedSdkSession`) is.
- The order on a connection: `restore`, then `follow`, then `connected` once requests are allowed, again after each reconnect. An answer that comes after the scope changed is dropped.
- `onArrived` does what `forgetArrived` in `Composer.tsx` does: the sent images go from `attachmentDrafts`, the composer error is cleared, and an open composer gets a new input. It works for a chat that isn't on screen.
- The device id is a random id in AsyncStorage under `taskflow.draft-device`.
- What is typed before `restore` ends stays: `restoreDrafts` keeps what the store already has.
- A pairing that is removed deletes its stored drafts.

- [ ] **Step 1: Write failing tests:** text, record and an open submit come back under a new connection number, and the submit reads `unknown`; switching machines keeps the first one's drafts in storage, sends nothing for it, and brings them back; a closed chat's entry is deleted; a send that has just begun is in storage without waiting; after a taken one, no write held the sent text without `submitted`; an entry of 31 days is deleted and one of 29 isn't; a reconnect calls `connected` again; key card text is in no stored value.
- [ ] **Step 2:** Run the two files. Expected: the new tests fail.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** They pass.
- [ ] **Step 5:** Commit: `feat(mobile): unsent texts follow between devices and survive a restart`

## Task 4.2: Composer, leaving, the row, and interrupted chats

**Files:**
- Modify: `packages/mobile/src/session/Composer.tsx`, `packages/mobile/src/session/SessionScreen.tsx`, `packages/mobile/src/session/TranscriptView.tsx`, `packages/mobile/src/lib/sidebar-model.ts` and `packages/mobile/src/sidebar/useSidebarSections.ts`, `packages/mobile/src/attention/AttentionRow.tsx`, `scripts/pen-icons/mobile-manifest.ts` (add `edit`, then generate with `bun scripts/sync-pen-icons.ts --target mobile`)
- Create: `packages/mobile/src/session/use-chat-left.ts`
- Test: `Composer.test.tsx`, `SessionScreen.test.tsx`, `packages/mobile/src/lib/attention-list.test.ts`

**Rules**

- **Remote text in an open composer:** the native input shows it. After a send, `resetInput()` still runs, also when the emptied draft has already arrived. A remote emptying of a text that was in the input runs `resetInput()` too, or iOS can put it back.
- **Leaving:** `left` when the screen loses focus, when `AppState` becomes `background` (not `inactive`: the app switcher and Control Center cause that), and when the pane on iPad shows another chat. A sheet over the chat is not leaving. On `background`, call `left` first, then `flush()`.
- **Row:** the sidebar model takes `unsentSince` by session id. An `unsent` row has the `edit` icon instead of the dot and a muted reason. `sessionRowLabel` and the sidebar dots don't change. The tab badge counts the row.
- **Interrupted chat:** `TranscriptBar` shows "Unsent answer", the text (at most 6 lines high, then scrolling), "Copy" and "Clear" above Resume and Close. Copy uses the same clipboard module as `CodeBlock.tsx`.

- [ ] **Step 1: Write failing tests:** a remote text appears in the composer; a send whose emptied draft arrives before the answer still replaces the input; `background` reports the chat left and `inactive` doesn't; a sheet doesn't; the row's label for VoiceOver contains "unsent answer"; an interrupted chat with an unsent answer is in the list; the bar shows the text, and Clear empties it.
- [ ] **Step 2:** Run the three files, one process each. Expected: the new tests fail.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** They pass; `bun run typecheck` and `bunx oxlint packages/mobile scripts` are clean.
- [ ] **Step 5:** Commit: `feat(mobile): chats with an unsent answer are listed in Attention`
