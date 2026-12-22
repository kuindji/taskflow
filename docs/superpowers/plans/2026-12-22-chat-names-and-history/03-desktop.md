# Section 3: Desktop

## Task 3.1: Tab length

**Files:**
- Create: `packages/shared/src/utils/tab-label.ts`
- Modify: `packages/shared/src/index.ts`, `packages/ui/src/components/workspace/TabItem.tsx`, `packages/tui/src/opentui/app.ts` (`rebuildTabs` ~786)
- Test: `packages/shared/src/utils/tab-label.test.ts`, `packages/ui/src/components/workspace/TabItem.test.tsx`

**Produces:** `const TAB_LABEL_MAX = 24` and `shortTabLabel(label: string): string`: unchanged up to 24 characters, else the first 23, right-trimmed, plus "…". Count user-visible characters with `Intl.Segmenter`, so an emoji is never split.

`TabItem` and `TabItemOverlay` show the short label. The tooltip shows the full label when it was cut, and the path under it when there is one. Renaming edits the full label; widen the input to fit (`w-40`).

- [ ] Write failing tests: 24 characters unchanged; 25 becomes 23 + "…"; a family emoji at the cut stays whole or is dropped whole; the tab shows the short label, the rename input the full one; the tooltip has both name and path for a file tab.
- [ ] Run both files, one at a time. Expected: FAIL. Implement. Expected: PASS.
- [ ] Commit: `feat(ui): limit tab names to 24 characters`

## Task 3.2: Chats panel

**Files:**
- Create: `packages/ui/src/stores/closed-chat-store.ts`, `packages/ui/src/components/panels/ChatsPanel.tsx`, `packages/shared/src/utils/closed-chats.ts`
- Modify: `packages/ui/src/stores/ui-store.ts`, `packages/ui/src/components/AppShell.tsx`, `packages/ui/src/App.tsx`, `packages/ui/src/components/workspace/TaskHeader.tsx`, `packages/ui/src/components/workspace/SdkSessionPane.tsx`, `packages/ui/src/stores/session-helpers.ts`, `packages/ui/src/stores/session-sync.ts`, the Pen icon source if the icon is missing
- Test: `packages/ui/src/stores/closed-chat-store.test.ts`, `packages/ui/src/components/panels/ChatsPanel.test.tsx`, `packages/shared/src/utils/closed-chats.test.ts`

**Produces:**

```ts
// shared, used by mobile too
groupClosedChats(chats: ClosedChat[], now: Date): { title: string; chats: ClosedChat[] }[]
//   titles: "Today", "Yesterday", then the local date, e.g. "18 December"
filterClosedChats(chats: ClosedChat[], query: string): ClosedChat[]   // case-insensitive, by label

// store, keyed by workspace key ("task:<id>" / "project:<id>")
interface ClosedChatSlice { chats: ClosedChat[]; status: "loading" | "ready" | "outdated" | "error"; error?: string }
fetch(workspaceKey: string): Promise<void>;
restore(workspaceKey: string, sessionId: string): Promise<ClosedChatRestoreResponse>;
remove(workspaceKey: string, sessionId: string): Promise<void>;
restoreLast(workspaceKey: string): Promise<void>;   // 3.3
```

- UI store: `chatsPanelOpen`, `toggleChatsPanel()`. All four toggles close the other three. `AppShell` treats it like the wiki panel, including `registerPanel("fileexplorer")`.
- Header: a button after Wiki, "Show chats" / "Hide chats", with a speech-bubble Pen icon. Not shown as available for the master workspace.
- Fetch when the panel opens, when the workspace changes while it is open, on `CLOSED_CHATS_CHANGED` for a loaded owner, and on reconnect. Drop a machine's slices through `registerBackendReset`. Ignore a response that arrives after the workspace changed.
- A backend that rejects the message type as unknown is `outdated`. It answers exactly `No handler for message type: closed-chat:list` (`ws/router.ts`); any other failure is `error`.
- Row: agent icon, name, "closed HH:MM"; dimmed with "Can't be restored" and the reason as tooltip when not restorable. Click or Enter restores and, once the tab exists, activates it. Arrow keys move, following `WikiTree`. The row menu has "Delete", with a confirmation titled `Delete "<name>"?` and text "The conversation is removed from Taskflow and can't be restored."
- While a restore runs, the row shows a spinner and ignores clicks. An error shows in the row.
- `Tab.restoreError?: string`, copied from the ref in `createSessionTab` and `syncPaneTabs` (add it to the equality check). `InterruptedSessionBanner` then says "Conversation can't be continued" with the reason and "You can still read it here.", and keeps Resume when available and Close.

- [ ] Write failing tests:
  - grouping across local midnight; the filter.
  - store: fetch, broadcast refresh, `outdated`, machine reset, a late response for the previous workspace.
  - panel: groups, empty text, outdated text, offline text; click restores and activates; a not-restorable row; delete asks first; opening it closes the wiki panel.
  - banner with `restoreError`.
- [ ] Run the files one at a time (`mock.module` leaks between files). Expected: FAIL. Implement. Expected: PASS.
- [ ] Commit: `feat(ui): chats panel`

## Task 3.3: Reopen Closed Chat

**Files:**
- Modify: `electron/src/app-menu.ts` (after Close Tab), `electron/src/preload.ts`, the `window.taskflow` type, the UI code that handles `onCloseTab`, `packages/ui/src/stores/session-store.ts` (`closeTab`), `packages/ui/src/stores/closed-chat-store.ts`, `packages/ui/src/components/KeyboardShortcutsDialog.tsx`
- Test: `packages/ui/src/stores/closed-chat-store.test.ts`

Menu item "Reopen Closed Chat", `CmdOrCtrl+Shift+T`, sends `reopen-closed-chat`; preload exposes `onReopenClosedChat(callback)`.

`restoreLast(workspaceKey)`: wait for closes of that owner still running, fetch, restore the newest chat with `restorable` true. Calls for one workspace run one after another. Nothing to restore, or the master workspace: do nothing.

`closeTab` records its promise under backend id and owner key. It gets a pane key, which for the right split pane is `task:<id>:right`; strip the pane part for the record, and keep the pane key for choosing the next tab.

- [ ] Write failing tests:
  - **called while a close is running:** restores that chat, not the older one.
  - **the same after closing a chat in the right split pane.**
  - two quick calls: the newest, then the next, each once.
  - a not-restorable chat on top is skipped.
  - a close that fails doesn't block it.
- [ ] Run it. Expected: FAIL. Implement. Expected: PASS.
- [ ] Try it in the desktop UI against a sandboxed backend (see the handoff facts): name, cut, close, ⌘⇧T, panel, delete. Capture the panel in light and dark.
- [ ] Run `bun run typecheck`, the UI tests and the lint command from the handoff. Expected: PASS.
- [ ] Commit: `feat(ui): reopen the last closed chat`
