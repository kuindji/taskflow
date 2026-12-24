# 2. Desktop

**Files**
- Modify: `electron/src/app-menu.ts`, `electron/src/ipc-handlers.ts`, `electron/src/main.ts` (wire the setter), `electron/src/preload.ts`, `packages/ui/src/env.d.ts`
- Modify: `packages/ui/src/stores/ui-store.ts`, `packages/ui/src/stores/backend-store.ts`, `packages/ui/src/App.tsx`, `packages/ui/src/components/workspace/hooks/useWorkspaceKeyboardShortcuts.ts`
- Create: `packages/ui/src/components/BroadcastDialog.tsx` + `BroadcastDialog.test.tsx`

**Consumes:** section 1's messages, types and the two text functions.

**Produces:** `ui-store`: `broadcastOpen: boolean`, `setBroadcastOpen(open: boolean): void`. `backend-store`: `hasSeveralMachines(machines: MachineState[]): boolean`, true when more than one row has `keepAttached`. An offline machine the owner keeps attached counts: its section is still in the sidebar.

## Task 1: the menu item

- [ ] Failing test for `hasSeveralMachines` in `backend-store.test.ts`: no rows (Vite dev) → false; local only → false; one remote after "Work as" (local row not kept) → false; local + remote → true; local + a kept remote that is offline → true.
- [ ] `app-menu.ts`: `{ id: "broadcast", label: "Broadcast…", enabled: broadcastEnabled }` right after "Schedules"; it sends `open-broadcast`. `setBroadcastEnabled(value)` works like the `set…Checked` functions but sets `enabled`; the variable starts as `false`, and a menu rebuild keeps it.
- [ ] Preload: `onOpenBroadcast(callback)` and `sendBroadcastState(enabled: boolean)` on the channel `broadcast-state-changed`. Same in `env.d.ts`.
- [ ] `App.tsx`: an effect sends `!hasSeveralMachines(machines) && primaryId !== null`. `useWorkspaceKeyboardShortcuts`: `onOpenBroadcast` opens the dialog through `runIfNoDialogOpen`.

## Task 2: the dialog

`BroadcastDialog`, mounted in `App.tsx` next to `ScheduleManagementDialog`, built from `Dialog`, `Textarea` and `Button`.

- On open it asks `SDK_BROADCAST_TARGETS` on `primaryId` and shows `broadcastTargetText(count, machine name)`. The machine name is "this machine" for the local one or without a row, else what `nameOf` in `MachinesMenu` returns (move it to where both can use it). If the count fails to load, it shows `BROADCAST_UNAVAILABLE_TEXT`.
- The count is loaded again every 3 s while the dialog is open and nothing was sent yet: right after a restart it grows.
- Send is disabled when the text is blank, the count is 0 or unknown, a send is running, or `hasSeveralMachines`. In the last case the line reads "Several machines are attached. Detach the others to broadcast."
- Cmd+Enter sends, Enter makes a new line. The textarea has the focus on open.
- While sending: the button shows the spinner, and the dialog can't be closed.
- After success: the text field gives way to `broadcastResultLines`, one line each, and a "Done" button.
- After a failed request: the error is under the field and the text stays. The `broadcastId` (`crypto.randomUUID()`) stays the same until the text changes or the dialog is closed.
- Closing throws the text away.

- [ ] Failing component tests (model: `AttentionPopover.test.tsx`), with `sendRequest` mocked:
  - shows the count and the machine; sends `{ broadcastId, text }` with the text untouched, to the primary machine
  - Send is disabled for a blank text, for 0 chats and with several machines, also when the second one is attached while the dialog is open
  - a failed count shows `BROADCAST_UNAVAILABLE_TEXT`
  - a failed send keeps the text; pressing Send again uses the same `broadcastId`; after an edit it is a new one
  - the result replaces the field; Escape does nothing while sending
- [ ] Implement, pass.
- [ ] Check in the real app: dev backend in a sandbox (memory: dev backend sandbox), the window driven through its debug port and never raised. Look at the menu item, the dialog in a light and a dark theme, and the result.
- [ ] Typecheck, lint, format. Commit: `feat(ui): Broadcast in the app menu (TSK-78)`
