# Section 6: Desktop UI

## Task 6.1: The waiting dialog

**Files:** Create `packages/ui/src/stores/restart-store.ts` (holds the `RestartView`, dialog open state), `packages/ui/src/components/sidebar/RestartDialog.tsx` and its test. Modify `UpdateDialog.tsx`, `TaskSidebar.tsx`.

The bridge is there since Section 5 (`env.d.ts`): `getRestartView`, `onRestartView`, `onOpenRestartDialog`, `beginRestart`, `cancelRestart`, `forceRestart`, `setUnsavedWork`, `onFreezeWindow`, `onReleaseWindow`. `forceRestart` is what `Update now`, `Update anyway`, `Update without resuming` (`withoutList: true`), the cover's `Restart now` and `Try again` all call; after `save-failed`, so is `Try again`.

Layout and wording follow the sketch in the spec. Row states: `needs you`, `working · 4 min`, `background command`, `starting`, `scheduled run`, `unsaved changes`, and `finishing · 1 min` for a request (its label, shown once it is 2 s old). Title `Updating when agents finish: 12 of 15 ready`, or `Restarting when agents finish: …`. `ready` is `totalChats` minus blocking chats. The last button is `Update now` or `Restart now`.

- Clicking a row closes the dialog and opens the chat from its `SessionOwnerRef`, the schedules view, or the file. `handleNotificationNavigate` only opens task chats and stops when there is no project. Extract `openSession(backendId, owner, sessionId)` into `packages/ui/src/lib/open-session.ts` for Master, project and task chats, and let the notification handler use it too.
- `Update now` with unsaved work asks first: `Unsaved changes in 2 places will be lost.` with `Update anyway` and `Back`. `Update anyway` sends the revision it showed. `confirmUnsaved` shows the question again with the current list.
- In `committing` and `restarting` a cover over the whole window says `Restarting Taskflow…` and takes all input. In `committing` it has a Cancel button. With `backendUnreachable` it also has `Restart now` and the text for `backendUnreachable` below, since pressing it may lose the list, and with the error `still-running` it says `The old backend is still running.` with `Try again`.
- `backendUnreachable`: `Taskflow's backend isn't answering. Updating now may stop chats without resuming them.`
- `error` of kind `save-failed`: `Couldn't save the list of chats to resume: <reason>.` with `Try again` and `Update without resuming`.
- While waiting, the sidebar button shows `12/15`; hiding the dialog keeps the wait. The dialog opens by itself when a wait starts, on `onOpenRestartDialog`, and when the window loads while one is on (the menu item may have just opened it).
- The cover must be above `ConnectionOverlay` (`z-50`, "Connecting to backend…"), which appears as soon as the backend exits, and use `useRegisterOverlay` as it does, or browser tabs show through. It follows `phase`, so it is back after a reload, too.

- [ ] **Step 1: Failing tests** for the title counts, row order and texts, the unsaved confirmation and its repeat, the cover blocking keyboard input, the unreachable text, and each button's bridge call. `openSession` activates the exact tab for a Master, a project and a task chat. **Step 2:** Implement, tests pass.
- [ ] **Step 3:** Look at it in dark and light themes at the narrow sidebar width. **Step 4:** Commit `feat(ui): show what a restart is waiting for`.

## Task 6.2: Unsaved work

**Files:** Create `packages/ui/src/lib/unsaved-work.ts` and its test. Modify `editor-dirty-state.ts`, `NewTaskDialog.tsx`, `markdown-input-store.ts`.

**Produces:** `setUnsavedWork(id: string, label: string | null): void` (null removes it) and `openUnsavedWork(id: string): void`. Until a page registers `onFreezeWindow`, the preload answers for it with an empty report. Every change is sent through `window.taskflow?.setUnsavedWork` with a revision that grows on each edit, not only when an entry appears, and the full set again on load. The `onFreezeWindow` handler shows the cover, drops focus, waits up to 4 s for `flushDrafts()` (6.3) and answers with the current report. `onReleaseWindow` removes the cover and gives focus back.

Sources: files with unsaved edits on every machine (label: file name), an open New Task dialog with text (`New task`), a non-empty Markdown input box (`Input for <session label>`).

- [ ] **Step 1: Failing tests:** editing, saving, discarding and closing a file; a machine being detached clears its files; the dialog closing clears its entry; a second edit to the same file raises the revision; a freeze answers after a paused draft write finishes; if it doesn't within 4 s, the answer has an entry for it. **Step 2:** Implement, tests pass. **Step 3:** Commit `feat(ui): hold a restart for unsaved work`.

## Task 6.3: Drafts survive, composer hint

**Files:** Create `packages/ui/src/lib/draft-persistence.ts` and its test. Modify `packages/session-ui/src/media/composer-attachments.ts`, `SdkComposer.tsx`, `SdkSessionView.tsx`. `session-ui` is also used by the phone app, so browser storage stays in `packages/ui` and reaches the composer as an optional prop.

- Text: `draftsBySession` and `queuedEditsBySession` go to `localStorage`, 300 ms after a change and on `pagehide`. They are loaded before the first chat renders. A saved draft is removed only when it is sent, emptied, or its session is closed (`forgetSession`). Detaching a machine runs `clearBackend`, which drops drafts from memory: that must not reach storage, and attaching again loads them back.
- Images: a picked, dropped or pasted file goes to IndexedDB per session key at once, before `prepareAttachmentImage`, and is written even if the composer closes meanwhile. When the composer opens they are added again through `addFiles`, which uploads them anew. Sending or removing an image deletes it.
- `flushDrafts(): Promise<void>` settles when all pending text and image writes are done.
- A draft write that is still pending at the end of a freeze, or that failed, is unsaved work: `Unsent message in <session label>`, set with `setUnsavedWork` and removed once the write succeeds or the draft is sent or emptied. So it holds an automatic restart, and Update now asks first.
- The data folder change relaunches too, and its backend is gone before the window could object. So `SettingsModal` awaits `flushDrafts()`, up to 4 s, before it sends the change. If a write is still pending or failed: `Some unsent messages couldn't be saved and will be lost.` with `Change anyway` and `Cancel`. The restart cover is up from the flush until the relaunch, so nothing new can be typed or pasted during the move. It comes down if the change fails or needs a choice from the owner.
- A restored queued edit waits for the chat's first snapshot (`snapshotEpoch > 0`): `SdkSessionView` cancels an edit whose row isn't in the queue, and the queue is empty until then. If the snapshot doesn't have the row, the edited text becomes the chat's draft, after a blank line if there is one already.
- A saved draft whose session no longer exists is dropped once that machine's sessions have loaded.
- Hint in the composer of a local chat while waiting: `Taskflow is about to restart. Messages will be sent afterwards.`

- [ ] **Step 1: Failing tests:** text and queued edits come back in a new store; a sent draft doesn't; a removed image doesn't; an image whose preparation is still paused does; in the mounted view with a delayed snapshot, a restored queued edit is still open when its row arrives, and becomes the draft when it doesn't; storage errors (quota) don't break typing and show up as unsaved work; a data folder change with a paused image write asks first and sends nothing on Cancel; a draft on a remote machine is back after the real detach, a new store, and attaching again; the hint shows for local chats only.
- [ ] **Step 2:** Implement, tests pass. **Step 3:** In the dev app: type text, attach an image, use Restart Taskflow, and see both again.
- [ ] **Step 4:** Commit `feat(ui): keep unsent drafts across a relaunch`.
