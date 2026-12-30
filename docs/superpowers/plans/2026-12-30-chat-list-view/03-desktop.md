# Section 3: Desktop

**Consumes:** `chatStateOf`, `groupOpenChats` from section 1.

## Task 1: Rows

**Files:** modify `packages/ui/src/components/sidebar/attention-rows.ts`; create `chat-rows.ts`, `chat-rows.test.ts` beside it; modify `stores/session-helpers.ts` (`Tab.createdAt?: string`, set in `createSessionTab`), `stores/session-sync.ts` (`syncPaneTabs` fills it in), `stores/session-store.ts` (`createSession`'s own tab gets the current time).

The walk over projects, tasks and Master tabs in `buildAttentionRows` becomes one function both lists use, `openChats(sources)`: agent sessions of live machines, with owner, project, task and attention. `buildAttentionRows` keeps its output exactly; its tests don't change.

```ts
export interface ChatRow {
    backendId: string; owner: SessionOwnerRef; sessionId: string; type: AgentType; label: string;
    createdAt: string; state: ChatState; attention: Attention | null;
    machine: string | null;   // only when rows span machines
    project: string; task: string | null; branch: string | null;
}
export function buildChatRows(sources: AttentionSources & { branchByTarget: Record<string, string | null> }): ChatGroup<ChatRow>[];
```

Branch: `chatBranch(root.worktree, branchByTarget[root.id], branchByTarget[project.id])`, where `root` is the parent of a subtask, else the task. Not through `changeTargetId`: it answers the project for a worktree that isn't ready. Master has none. A row without a `createdAt` has `""`, and no age (`chatAge`).

- [ ] Tests: shells and editors out, a CLI agent in; the branch cases above; `machine` only when rows span machines; a tab without `createdAt` is last in its group; the attention tests pass unchanged.
- [ ] Implement, run, commit `feat(ui): rows of the chat list`.

## Task 2: The view and the list

**Files:** create `components/sidebar/ChatList.tsx`, `ChatList.test.tsx`, `SidebarViewSwitch.tsx`, `hooks/useOpenChatSources.ts` (the store reads `useAttentionRows` has now, for both), `hooks/useChatListNavigation.ts`; modify `AttentionPopover.tsx`, `TaskSidebar.tsx`, `hooks/useSidebarNavigation.ts` (an `enabled` argument), `stores/ui-store.ts` + test.

- `ui-store`: `sidebarView: "projects" | "chats"` and `setSidebarView(view)`, in `localStorage` under `taskflow.sidebarView`. Any other stored value is `projects`. A `localStorage` that throws doesn't break the switch.
- Shown view: `chats` only when neither archived tasks nor archived projects are shown. Choosing Chats turns archived projects off. The switch isn't there with archived tasks, as the + buttons aren't.
- Top bar in the chat view: switch, "+ Chat", "+ Task"; in a narrow sidebar icons only, as today (`plus` for a chat).
- The dot of an idle or interrupted row is a hollow ring drawn by `ChatList` (`border-border`, 8 px): `StatusDot` draws nothing without a status, and other places rely on that.
- Row as in the mockup: no card, `hover` and `selected` colours of `TaskCard`, radius `lg`; name `text-sm`, one line, full text as `title`; lines 2 and 3 `text-xs`, aligned with the name; branch in mono with `git-branch`. An unsent row has the edit icon in the dot's place. `AttentionApproval` below, with `useSettledList` over all rows.
- A click calls `openSession(backendId, owner, sessionId)`. The highlighted row is the front tab of the focused pane of the open workspace, leaving out closing tabs (`withoutClosing`, `frontTab`, as `SplitContainer` does).
- Keys, when the sidebar has the focus: Cmd+Up / Cmd+Down go to the previous / next row and open it, Cmd+1 to 9 open that row, and Cmd held shows the numbers (`KeyBadge`). The focus stays in the sidebar, so `setFocusedPanel("sidebar")` follows `openSession`. Cmd+0 stays Master Workspace: `useSidebarNavigation` keeps handling it, and `enabled` turns off only the arrows and 1 to 9.
- Drops onto the list make a new task as on the projects (`TaskDropZone` stays around it).
- Empty: "No open chats."

- [ ] Tests: the store (saved, restored, bad value, throwing storage); the list shows headings in order with counts, project / task, branch; a click opens the chat; an approval's answer goes to its own chat; a request with only a title shows it; a row and its buttons are out of the drag region; Cmd+Down moves by one row and keeps the sidebar's focus; `TaskSidebar` shows the projects while archived projects are shown.
- [ ] Implement, run, commit `feat(ui): list open chats in the sidebar`.

## Task 3: New chat

**Files:** create `components/sidebar/NewChatDialog.tsx`, `NewChatDialog.test.tsx`; modify `ChatList.tsx` or `TaskSidebar.tsx` to open it.

A `Dialog` with Project and Task `Select`s and the installed agents of the project's machine as a radio group (favourites first, then the rest). Projects: Master Workspace when the primary machine is live, then every project of a live machine that isn't archived, named "Machine · Project" when several machines are connected. Task: "No task" and the project's active top-level tasks and subtasks, with the branch beside the name; a task with a pending or failed worktree is disabled; one without a worktree can be chosen. The default place is the first of these that can be chosen in the form: the open workspace, that of the newest chat, the first project, Master Workspace. With none, Start is disabled; the default agent is the machine's `general.defaultAgent` when installed, else the first.

Start: `createSession({ ...owner, backendId }, agent, …, targetWorkspaceKey)` with `focusedPaneKey` of the owner's workspace, as the tab bar's buttons do, so a split keeps its focused pane; then `openSession(backendId, owner, sessionId)`, then close. While it runs the form is disabled and stays open; an error shows in the dialog and the form stays. Changing the project resets the task to "No task", and the agent when the new machine doesn't have it.

- [ ] Tests: a task sends `{taskId, backendId}`; "No task" sends `{projectId, backendId}`; Master sends `{master: true, backendId}`; an error keeps the dialog open with its text; a task with a pending or failed worktree can't be picked, one without a worktree can; the first two aren't the default when open; Master isn't offered while the primary is offline; with the right pane focused the chat opens there; two machines with the same project name are told apart and start on the right one.
- [ ] Implement, run, typecheck, lint, commit `feat(ui): start a chat from the chat list`.
- [ ] Look at it in a browser with a sandbox backend: both views at 180, 220 and 350 px, the dialog, an approval, a dark and a light theme. Mouse on the switch in the packaged drag area can't be seen this way: check the class is on every button.
