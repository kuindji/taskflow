# Section 6: Desktop UI

## Task 6.1: The waiting dialog

**Files:** Create `packages/ui/src/stores/restart-store.ts` (holds the `RestartView`, dialog open state), `packages/ui/src/components/sidebar/RestartDialog.tsx` and its test. Modify `UpdateDialog.tsx`, `TaskSidebar.tsx`.

Layout and wording follow the sketch in the spec. Row states: `needs you`, `working · 4 min`, `background command`, `starting`, `scheduled run`, `unsaved changes`. Title `Updating when agents finish: 12 of 15 ready`, or `Restarting when agents finish: …`. `ready` is `totalChats` minus blocking chats. The last button is `Update now` or `Restart now`.

- Clicking a row closes the dialog and opens the chat (reuse `handleNotificationNavigate`), the schedules view, or the file.
- `Update now` with unsaved work asks first: `Unsaved changes in 2 places will be lost.` with `Update anyway` and `Back`.
- `backendUnreachable`: `Taskflow's backend isn't answering. Updating now may stop chats without resuming them.`
- `error`: `Couldn't save the list of chats to resume: <reason>.` with `Try again` and `Update without resuming`.
- While waiting, the sidebar button shows `12/15`; hiding the dialog keeps the wait. The dialog opens by itself when a wait starts.

- [ ] **Step 1: Failing tests** for the title counts, row order and texts, the unsaved confirmation, the unreachable text, and each button's bridge call. **Step 2:** Implement, tests pass.
- [ ] **Step 3:** Look at it in dark and light themes at the narrow sidebar width. **Step 4:** Commit `feat(ui): show what a restart is waiting for`.

## Task 6.2: Unsaved work

**Files:** Create `packages/ui/src/lib/unsaved-work.ts` and its test. Modify `editor-dirty-state.ts`, `NewTaskDialog.tsx`, `markdown-input-store.ts`.

**Produces:** `setUnsavedWork(id: string, label: string | null): void` (null removes it) and `openUnsavedWork(id: string): void`. Every change is sent through `window.taskflow?.setUnsavedWork`, and the full set again on load.

Sources: files with unsaved edits on every machine (label: file name), an open New Task dialog with text (`New task`), a non-empty Markdown input box (`Input for <session label>`).

- [ ] **Step 1: Failing tests:** editing, saving, discarding and closing a file; a machine being detached clears its files; the dialog closing clears its entry. **Step 2:** Implement, tests pass. **Step 3:** Commit `feat(ui): hold a restart for unsaved work`.

## Task 6.3: Drafts survive, composer hint

**Files:** Create `packages/ui/src/lib/draft-persistence.ts` and its test. Modify `packages/session-ui/src/media/composer-attachments.ts`, `SdkComposer.tsx`, `SdkSessionView.tsx`. `session-ui` is also used by the phone app, so browser storage stays in `packages/ui` and reaches the composer as an optional prop.

- Text: `draftsBySession` and `queuedEditsBySession` go to `localStorage`, 300 ms after a change and on `pagehide`. They are loaded before the first chat renders. A saved draft is removed only when it is sent, emptied, or its session is closed (`forgetSession`). Detaching a machine runs `clearBackend`, which drops drafts from memory: that must not reach storage, and attaching again loads them back.
- Images: the attached files go to IndexedDB per session key. When the composer opens they are added again through `addFiles`, which uploads them anew. Sending or removing an image deletes it.
- A saved draft whose session no longer exists is dropped once that machine's sessions have loaded.
- Hint in the composer of a local chat while waiting: `Taskflow is about to restart. Messages will be sent afterwards.`

- [ ] **Step 1: Failing tests:** text and queued edits come back in a new store; a sent draft doesn't; a removed image doesn't; storage errors (quota) don't break typing; a draft on a remote machine is back after the real detach, a new store, and attaching again; the hint shows for local chats only.
- [ ] **Step 2:** Implement, tests pass. **Step 3:** In the dev app: type text, attach an image, use Restart Taskflow, and see both again.
- [ ] **Step 4:** Commit `feat(ui): keep unsent drafts across a relaunch`.
