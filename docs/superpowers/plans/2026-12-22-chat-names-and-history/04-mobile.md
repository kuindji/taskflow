# Section 4: iPad and iPhone

**Gate:** starts only when `task/main-tabs-and-usage-limits` (TSK-32/33) is in `main`. Then merge `main` into this branch and re-check the names below against the merged code. They were read from that branch on 2026-12-22.

## Task 4.1: State and list

**Files:**
- Create: `packages/mobile-core/src/closed-chats.ts`, `packages/mobile/src/chats/useClosedChats.ts`, `packages/mobile/src/chats/ClosedChatList.tsx`
- Modify: `packages/mobile-core/src/index.ts`, `packages/mobile/src/session/close-session.ts`, `packages/mobile/src/session/TranscriptView.tsx` (`TranscriptBar`), `packages/mobile/src/session/SessionScreen.tsx`
- Test: `packages/mobile-core/src/closed-chats.test.ts`, the existing test for `close-session.ts`

**Produces:**

```ts
type ClosedChatOwner = { taskId: string } | { projectId: string };
type ClosedChatsState = { kind: "loading" } | { kind: "outdated" } | { kind: "error"; message: string } | { kind: "ready"; chats: ClosedChat[] };
loadClosedChats(transport, owner): Promise<ClosedChatsState>
restoreClosedChat(transport, sessionId): Promise<ClosedChatRestoreResponse>
deleteClosedChat(transport, sessionId): Promise<void>
useClosedChats(owner: ClosedChatOwner | null): { state: ClosedChatsState; refresh(): void }
<ClosedChatList owner={…} topInset={…} onRestored={(sessionId: string) => void} />
```

- `outdated` is exactly one of two answers: `Message type "closed-chat:list" is not permitted for mobile` (an older backend checks the policy first) or `No handler for message type: closed-chat:list`. Everything else, including "Mobile session has been revoked", is `error`. Use one shared function with the desktop store, in `packages/shared/src/utils/closed-chats.ts`.
- The hook refetches on `CLOSED_CHATS_CHANGED` for its owner, on reconnect, and on return to the foreground. It drops a response that belongs to another owner or machine.
- The list uses `groupClosedChats` from `@taskflow/shared`, the theme's list styles, pull to refresh and the texts from the Global Constraints. CLI rows are dimmed with "Desktop only" and do nothing. A row that can't be restored says so and still tries on tap. Long press opens "Delete" with a confirmation; also a VoiceOver action. No delete for CLI rows.
- After a restore, refresh tasks before `onRestored`, so the chat exists when it opens. `read-only` also opens it.
- `closeSessionAlertCopy` no longer says the transcript is removed. New text: "You can restore it from Chats for 30 days." With a running agent: "This stops the agent. You can restore the chat from Chats for 30 days."
- `TranscriptBar` takes `reason?: string` (the ref's `restoreError`) and shows it instead of the restart text.

- [ ] Write failing tests: the four states, with both answers of an old backend and a revoked pairing; owner and machine changes during a load; the new alert texts.
- [ ] Run them. Expected: FAIL. Implement. Expected: PASS.
- [ ] Commit: `feat(mobile): closed chat list`

## Task 4.2: iPad panel

The panel belongs to the regular layout. Below `REGULAR_WIDTH_MIN` (700) `HomeSplit` has no `WorkspacePane`, on an iPad too, so there the ways in from 4.3 apply.

**Files:**
- Create: `packages/mobile/src/chats/ChatsPanel.tsx`
- Modify: `packages/mobile/src/workspace/WorkspacePane.tsx`, `packages/mobile/src/workspace/TabBar.tsx`, `packages/mobile/src/navigation/HomeSplit.tsx`, `packages/mobile/src/lib/layout.ts`
- Test: `packages/mobile/src/lib/layout.test.ts`

**Produces:** `CHATS_PANEL_WIDTH = 300` and `chatsPanelMode(paneWidth: number): "beside" | "over"`: `beside` when `paneWidth - 300 >= MIN_WORKSPACE_PANE_WIDTH` (380), else `over`.

- A Chats button in `WorkspaceHeader`'s `right`, before the "…" button, also when no chat is open. `HomeSplit` holds the open state for the current machine; it stays open when another task is selected and shows that task's chats.
- `over`: the panel slides in from the right above the chat, with a dimmed area that closes it. `beside`: the chat narrows. In both, `SessionScreen` stays mounted at the same place in the tree, so draft and scroll position survive.
- Restoring selects the chat's tab. In `over` mode it also closes the panel.
- `TabBar` uses `shortTabLabel`; the accessibility label keeps the full name.

- [ ] Write the failing layout test (679 → over, 680 → beside). Expected: FAIL. Implement. Expected: PASS.
- [ ] Simulator, iPad: landscape, portrait and Split View, light and dark. Type a draft, scroll up, toggle the panel, resize: both survive.
- [ ] Commit: `feat(mobile): chats panel on iPad`

## Task 4.3: Swipe, screen and menu (iPhone and narrow iPad)

**Files:**
- Create: `packages/mobile/src/chats/ChatsScreen.tsx`, `packages/mobile/src/sidebar/SwipeRow.tsx`, `packages/mobile/src/lib/swipe-row.ts`
- Modify: `packages/mobile/src/navigation/types.ts`, `packages/mobile/src/navigation/RootNavigator.tsx`, `packages/mobile/src/sidebar/TaskCard.tsx`, `packages/mobile/src/sidebar/ProjectRow.tsx`, `packages/mobile/src/sidebar/SidebarScreen.tsx`, `packages/mobile/src/session/SessionMenuButton.tsx`
- Test: `packages/mobile/src/lib/swipe-row.test.ts`

**Produces:**
- Route `Chats: { owner: ClosedChatOwner; title: string }`, a screen built like `ArchivedScreen`.
- `<SwipeRow actionLabel="Chats" onAction={…} enabled={…}>`, with `PanResponder` and `Animated`. The pure rules are in `swipe-row.ts`:

```ts
const SWIPE_ACTION_WIDTH = 88;
claimsSwipe(dx: number, dy: number): boolean      // leftwards, |dx| > 12 and |dx| > 2 * |dy|
settlesOpen(dx: number, vx: number): boolean      // past half the width, or vx < -0.5
```

- One row open at a time. Scrolling, tapping elsewhere or leaving the screen closes it. Only the row's header part swipes, not the sessions of an expanded row.
- Both row types get a "Chats" accessibility action. `enabled` is true in the compact layout, on either device, and false in the regular one, where the panel does that job. Decide by the layout, never by the device.
- `SessionMenuButton` gets `onChats?: () => void` and shows "Chats" first when it is set. The compact layout sets it to open the route for the chat's task or project; the regular one leaves it out.
- Restoring from the screen replaces it with the chat, so Back returns to where the user came from. From a chat's "…" menu, the stack must not end up with the same chat twice.

- [ ] Write failing tests for the two rules: a vertical drag with 15 points of sideways drift is not claimed; -20/3 is; opens at -45, stays closed at -40 without speed, opens at -20 with speed -0.8.
- [ ] Run it. Expected: FAIL. Implement. Expected: PASS.
- [ ] Add a test that exactly one way in exists at 699 and at 700 points: swipe and menu, then the panel button.
- [ ] Simulator, iPad in Split View: go from wide to narrow with the panel open, and back. Chats can be reached at every width.
- [ ] Simulator, iPhone: swipe a task and a project row, scroll the list fast, VoiceOver action, restore from both ways in, a task with no open chats, light and dark.
- [ ] Run `bun run typecheck` and the mobile tests. Expected: PASS. Shut the simulator down.
- [ ] Commit: `feat(mobile): open closed chats from a swipe or the chat menu`
