# 5. Desktop: Branches panel

**Files**
- Create: `packages/ui/src/components/panels/BranchesPanel.tsx`, `BranchRow.tsx`, `DeleteBranchDialog.tsx`, with tests
- Modify: `packages/backend/src/handlers/git.ts`; in `packages/ui/src`: `stores/ui-store.ts`, `components/AppShell.tsx`, `App.tsx`, `components/workspace/TaskHeader.tsx`, `components/panels/TaskInfoPanel.tsx`
- Delete: `components/panels/ProjectGitRefsSection.tsx` and its test; `MSG.GIT_REPO_REFS`, its payload and handler, `listRepoRefs`, `GitRepoRefsResult`, `GitBranchEntry` and their tests. `GIT_REPO_REFS_CHANGED` and `GitWorktreeEntry` stay.

**Consumes:** `useBranches`, `requestNewTaskOnBranch` (section 4); `GIT_BRANCH_STATES`, `GIT_BRANCH_DELETE_PREVIEW`, `GIT_BRANCH_DELETE`.

**Produces:** `branchesPanelOpen: boolean` and `toggleBranchesPanel()` in `ui-store`.

## Task 1: the slot and the button

- `toggleTaskInfo` closes Branches and `toggleBranchesPanel` closes Info. The app menu's Info entry goes through `toggleTaskInfo` already.
- `AppShell` shows either in the right slot, with `taskInfoWidth` and the panel ID `taskinfo`, as the left slot does with its four.
- The header button is next to Info, icon `git-branch`, "Show branches" / "Hide branches".
- The panel shows the active workspace's project. Notes, in `ChatsPanel`'s style: no project, "This machine is offline.", "Not a git repository.", and "Update Taskflow on this machine to see its branches." for `unsupported`.

- [ ] Write the failing tests: opening one closes the other, in both directions; both closed leaves no slot; each note.
- [ ] Run, implement, run; expect a pass. Commit `feat(ui): a Branches panel beside Info`.

## Task 2: the rows

The header has the base ("compared with main") and refresh, which spins while `refreshing`. Below it the search and, when `originReached` is false, "Could not reach origin". `reloadKey` is made of the worktree states of all tasks on that machine, active and archived, because a task of another project in the same repository can hold a branch here. States are asked after every list and shown when they come; rows don't wait. The states' answer brings its own list, which replaces the shown one, so a state never sits beside another commit; `originReached` stays as it was. A late answer to an earlier question is dropped.

The panel also has to notice commits and pushes. The handlers of `GIT_PUSH`, `GIT_COMMIT`, `GIT_PULL` and `GIT_FETCH` broadcast `GIT_REPO_REFS_CHANGED`. For commits made in a terminal it reloads, at most once a second, when a `GIT_CHANGE_STATS` event of the project, or of any task on that machine, has another `branch`, `ahead` or `behind` than the last one.

| Hold | Row shows | Buttons |
|---|---|---|
| null | | Create task, Delete |
| `task` | "Task: <title>" or "Archived: <title>" | Open task |
| `worktree` | "worktree, no task", copy path | Delete |
| `elsewhere` | "main checkout", or the path with copy | none |
| `base` | | none |

Every row: name (full name in a tooltip), "local", "origin" or "local + origin", age, "Merged" or "N ahead, M behind", "N not pushed", "N to pull". No state yet, or none given: nothing in its place. Detached worktrees go at the bottom with path and short hash. Search matches the name and the task's title. Open task for an archived one opens the archived view, as the sidebar does.

- [ ] Write the failing tests: one per table row, with buttons; a push through Taskflow removes "1 not pushed" without a refresh; a stats event with only other line counts doesn't reload; a task of another project on the machine gets a branch: the list reloads; the states' answer has a newer commit than the list: the row shows the newer one; states arriving later; a missing state shows neither "Merged" nor counts; zero counts aren't shown; search by task title; Create task calls `requestNewTaskOnBranch`; Open task for active and archived.
- [ ] Run, implement, run; expect a pass. Commit `feat(ui): branch states, tasks and worktrees in one list`.

## Task 3: the delete dialog

It opens at once and shows that it is checking while the preview loads; Delete is off until then. A failed preview shows its error and a Retry.

- Checkboxes for what exists: "Worktree", "Local branch", "On origin". Worktree is ticked. Merged: all ticked. Not merged: `origin` isn't, unless it is the only thing there. With one thing there is no checkbox.
- Unticking Worktree unticks Local; ticking Local ticks Worktree.
- On origin is off with "Could not reach origin" when `originReached` is false.
- The loss follows the choice: `lost.local`, `lost.origin`, `lost.both`, or none for only the worktree. "N commits will be lost." in the warning colour, singular for 1. Nothing for 0. When `origin` wasn't reached and a copy there is known: "Could not check origin, so commits may still be there."
- Worktree ticked with changed files: "N uncommitted files will be lost."
- Nothing ticked: Delete is off.
- An error from the machine stays in the dialog, and Delete changes to Check again, which loads a new preview. The list reloads either way.

- [ ] Write the failing tests: ticks for merged and not merged; the coupling of Worktree and Local; the loss text for all four choices with `lost: { local: 1, origin: 0, both: 3 }`; only on `origin`; `origin` out of reach; the exact payload with `seen`, including `lost` for the choice; "has changed" leads to a new preview; a second click while deleting sends nothing.
- [ ] Run, implement, run; expect a pass. Commit `feat(ui): delete branches from the panel`.

## Task 4: remove the old section

- [ ] Delete what the Files list names. Move `formatWorktreeDisplayPath` to where the row needs it, if it does.
- [ ] `grep -rn "GIT_REPO_REFS\b\|listRepoRefs\|GitRepoRefsResult\|ProjectGitRefsSection" packages electron --include='*.ts' --include='*.tsx'` prints nothing. Typecheck, lint and the backend and UI tests pass.
- [ ] Look at the panel in the real UI in a dev instance (sandboxed data, never the owner's), in a light and a dark theme, at 150 px and 500 px width, with a long branch name. Commit `refactor(ui): drop the old branches section`.
