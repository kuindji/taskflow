# Section 2: Phone

**Consumes:** `chatStateOf`, `groupOpenChats` from section 1.

## Task 1: Rows

**Files:** create `packages/mobile/src/lib/chat-list.ts`, `chat-list.test.ts`; modify `lib/sidebar-model.ts` (`PillModel` gets `createdAt: string`, filled in `buildPills`; `WorkspaceModel` gets `branch: string | null`, from `chatBranch`, and `canStart: boolean`, false for a pending or failed worktree) and the fixtures that build pills by hand.

**Produces:**

```ts
export interface ChatRow {
    sessionId: string; createdAt: string; state: ChatState;
    pill: PillModel; workspaceId: string;
    project: string;            // MASTER_WORKSPACE_TITLE for master
    task: string | null; branch: string | null;
}
export function buildChatList(sections: readonly ProjectSection[], master: WorkspaceModel | null): ChatGroup<ChatRow>[];
export function chatRowLabel(row: ChatRow, now: Date): string;   // VoiceOver: name, state, approval title, place, branch, age
export function newChatWorkspace(sections, master, groups, selectedId: string | null): WorkspaceModel | null;
```

- [ ] Tests: shells and editors are left out; a CLI Claude is in; the branch of a ready, a pending and a failed worktree, of a task without one (the project's), and none for master; `canStart` for the four worktree states; `newChatWorkspace` skips workspaces that can't start, and returns the selected workspace, else the newest chat's (whatever its group), else the first project, else master, else null.
- [ ] Implement, run, commit `feat(ios): rows of the chat list`.

Rows and the Task selector read `WorkspaceModel.branch`, never `git.branch`: the badge also has the branch of a worktree that isn't ready. For a task, `reported` is `changeStats[task.id]?.branch`, undefined without stats. Ages come from `chatAge`; without one the row leaves it out.

## Task 2: The stored view

**Files:** create `packages/mobile/src/lib/home-view.ts` + test (a small store, dependencies injected, as `alerts/alert-settings.ts`), `packages/mobile/src/native/home-view-store.ts` (the instance); modify `native/preferences.ts` (`loadHomeView(): Promise<HomeView>`, `saveHomeView(view)`, key `taskflow.homeView`) and its test, `App.tsx` (loads it where `alertSettings` is loaded).

`type HomeView = "projects" | "chats"`. The store's value is `HomeView | null`, null until loaded; anything stored but `"chats"` is `"projects"`; a failed read is `"projects"`. A choice made before the load ends wins. A failed save keeps the choice for this run.

- [ ] Tests for each of those sentences; implement; commit `feat(ios): remember the main screen's view`.

## Task 3: New chat with selectors

**Files:** modify `session/NewSessionSheet.tsx`, `NewSessionSheet.test.tsx`.

New optional prop:

```ts
/** Lets the owner choose the workspace; the chat view's sheet. Without it the workspace is fixed. */
picker?: { sections: readonly ProjectSection[]; master: WorkspaceModel | null; onChange: (workspace: WorkspaceModel) => void };
```

With it: the title is "New chat"; two `Dropdown`s (Project, Task) take the banner's place; Shell isn't offered, and isn't the default either (both `choices` and `defaultChoice` depend on `terminalsSupported && !picker`; without a favourite agent "More agents" starts open, so there is a default); the CTA stays as it is. The body is wrapped in a `DropdownHost` as in `NewTaskSheet`. The Project options are master (when not null) and the sections; Task is "No task" and the section's tasks, each with its branch as `meta`, and is hidden for master. Choosing a project selects its own workspace. A task that can't start is disabled in the selector, and Start is disabled while the chosen one can't (the workspace is looked up in `sections` by id, so it follows a worktree that becomes ready). A change clears the error and the failed action. Both are disabled while creating.

- [ ] Tests: with a pending worktree neither a chat nor a terminal can start, and both can once it is ready; picking a project then a task sends `{taskId}`; "No task" sends `{projectId}`; master sends `{master: true}`; Shell is absent with the picker and present without; with two agents, no favourites and the picker, an agent is selected and started, not a shell; after a failed start, changing the project makes the button say "Start …" again and sends the new owner with a new launch id.
- [ ] Implement, run, commit `feat(ios): choose the project and task of a new chat`.

## Task 4: The screen

**Files:** create `sidebar/ChatRow.tsx`, `sidebar/ChatRow.test.tsx`, `sidebar/ChatListScreen.tsx`, `sidebar/HomeHeader.tsx`; modify `sidebar/SidebarScreen.tsx` (its header moves to `HomeHeader`, used by both), `navigation/HomeSplit.tsx` + test, `navigation/RootNavigator.tsx`, `navigation/HomeTabs.tsx`, `scripts/pen-icons/mobile-manifest.ts` (`folder-tree`), generated `ui/pen-icons.generated.ts`.

- `HomeHeader`: machine name, connection line, optional "+", the switch, the "…" menu. Order: +, switch, "…". The switch is a `GlassIconButton` with `chats` or `folder-tree`, labelled "Show chats" / "Show projects". Size 40, gap 8.
- "…" in the chat view: New task, Broadcast, Archived tasks. No "Show archived projects": it changes only the project list.
- `ChatListScreen`: `LegendList` of headings and rows, `ConnectionNotices` on top, pull to refresh with the same handler as the projects (move it to a hook, `sidebar/useHomeRefresh.ts`, which takes the open workspace's id, so archived tasks are still refreshed for a failed worktree's recovery), `useMinuteClock` for the ages, `useSettledList` over `sessionId:requestId` of all rows for the approvals. Empty: `attentionPlaceholder`'s rules with "No open chats." as the loaded text (give that function the text as a parameter).
- `ChatRow`: card (`theme.card`, radius 18, 8 between rows, 10 at the sides); name up to 2 lines, 15/20; lines 2 and 3 at 13/18 and aligned with the name; the project in the card's foreground, the rest muted; branch in mono with the `git-branch` icon, cut off at the end; "needs-you" text in `theme.warning`, semibold. `selected` uses `theme.selected`. An unsent row has the edit icon in the dot's place, as `AttentionRow` does. `AttentionApproval` below when the row has one, outside the pressable.
- `HomeSplit`: takes `view: HomeView | null` and `onViewChange`. Null draws the header alone. A row press on one pane calls `onOpenSession`; on two panes it dispatches `select` and `select-tab`, clears `paneFocus`, and closes the chats panel when that lies over the chat (`chatsMode === "over"`), as an alert tap does. "+" opens the sheet on `newChatWorkspace(...)` with the picker, whose `onChange` changes the workspace. The state says which way it was opened (`{ workspace, pick: boolean }`): "+" in the iPad's tab bar opens the fixed sheet, with Shell, in the chat view too. Changing the view to chats sets `showArchivedProjects` to false, so archived projects are neither listed nor selectable; the list and the picker read `sections`. A reveal request made while the chats are shown is dropped, so the projects don't jump later. On one pane, a workspace to show without a session (a new task with no agent, a target without `sessionId`) changes the view to projects, because the chats can't show it.
- `RootNavigator` reads the store with `useSyncExternalStore` and passes the tab's label to `HomeTabs`.
- Icon: `bun scripts/sync-pen-icons.ts --target mobile`; the diff must be the new icon only.

- [ ] Tests: `ChatRow` shows project, task, branch, state; without a branch no icon; an approval's answer goes to its own chat; a request with only a title shows it. `HomeSplit`: with `view="chats"` on two panes, a row press selects its workspace and tab; "+" opens the sheet with the selected workspace and the picker, the tab bar's "+" without it; a row press closes a panel that covers the chat; on one pane a task created without an agent shows the projects with that task revealed; switching to chats with archived projects shown hides them.
- [ ] Implement, run the touched test files, typecheck, lint, commit `feat(ios): list open chats on the main screen`.
- [ ] Look at it on a simulator against a sandbox backend (project memory "Dev backend sandbox"), iPhone and iPad widths: both views, the sheet, an approval, a long branch name.
