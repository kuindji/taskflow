# 3. Phone

**Files**
- Create: `packages/mobile/src/sidebar/BroadcastSheet.tsx` + `BroadcastSheet.test.tsx`
- Modify: `packages/mobile/src/sidebar/SidebarScreen.tsx`, `packages/mobile/src/navigation/HomeSplit.tsx` (it mounts the sidebar on iPhone and iPad), `HomeSplit.test.tsx` (mock the new sheet)

**Consumes:** section 1's messages, types and the two text functions.

**Produces:** `BroadcastSheet(props: { open: boolean; machineLabel: string; onClose: () => void })`; `SidebarScreen` gets `onBroadcast: () => void`.

- `SidebarScreen` menu: `{ value: "broadcast", label: "Broadcast" }` after "New task", disabled without a `transport`. Use an icon that `pen-icons.generated.ts` already has; if none fits, leave it out.
- The sheet follows `NewTaskSheet`: `Modal` as `pageSheet`, `SheetHeader` "Broadcast", a multiline `Field` with the count line above it, and "Send" right under the field. Not in a `SheetFooter`: in a page sheet the keyboard covers the footer, as the simulator showed.
- It behaves like the desktop dialog: the same rules for Send, the count loaded again every 3 s, the same `broadcastId` until the text changes, the result in place of the field with "Done", the text kept after an error, no closing while sending.
- An older machine refuses the message type. When the count request fails while connected, the sheet shows `BROADCAST_UNAVAILABLE_TEXT`.
- `HomeSplit`: `broadcastOpen` also counts for `obscured`, like `newTaskOpen`. A tapped alert closes this sheet as it closes the others, also during a send: the backend finishes it, and its result isn't shown (accepted).

- [ ] Failing tests (mocks: `SessionMenuButton.test.tsx`): the payload with the text untouched; Send disabled for a blank text and 0 chats; the same id on a retry and a new one after an edit; the result lines; the older-machine text.
- [ ] Implement, pass, one file at a time. Run `HomeSplit.test.tsx` too.
- [ ] Check in one iOS simulator against the sandboxed dev backend: menu, sheet with the keyboard open, result. Shut the simulator down and delete the build products afterwards.
- [ ] Typecheck, lint, format. Commit: `feat(mobile): Broadcast in the main screen's menu (TSK-78)`
- [ ] Whole-branch review by a fresh Opus. Then the TaskTray log and handoff, and the status "In review".
