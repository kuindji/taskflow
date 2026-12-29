# Tasks from existing branches, and a Branches panel

Date: 2026-12-29. Status: approved by the owner on 2026-12-29.

Items marked **(call)** were decided by the author, not by the owner.

## Why

The owner pushes a task's branch and deletes the task with its worktree. Later there is no way back:
a worktree task always starts a new `task/<title>` branch, "Also delete worktree and branch" removes
the local branch, and Taskflow never lists branches that exist only on `origin`.

The owner also wants one place to see which branches are merged, how far the others have moved, and to
delete them locally and on `origin`.

## Goals

1. Create a worktree task on a branch that already exists, local or on `origin`.
2. A Branches panel on desktop: state of each branch, Create task, Delete.
3. The same branch choice for new tasks on the phone and in `taskflow-cli`.
4. When deleting a task, a choice to delete only its worktree and keep the branch.

## Not included

- Bringing back the deleted task's description, notes or chats. It is a fresh task.
- Commits, changed files or diffs of a branch. The owner chose counts for now.
- A "delete all merged" button, the panel on the phone, and any change in the TUI.
- Remotes other than `origin` **(call)**.

## What would make this a failure

- The Branches panel deleting commits without having said so. This matters more than anything else here.
- Calling a branch merged when it is not. Missing a merged one is acceptable.
- A picked branch quietly turning into a new `task/...` branch.

## Approaches

**Getting to a branch**

- *Branch picker in New Task, and a panel button that opens New Task with the branch filled in.*
  Works on desktop, phone and CLI. **Picked by the owner.**
- *Only a button on each branch row.* Less to build, but nothing for the phone or CLI.

**Where branches live**

- *A side panel in the slot the Info panel uses, one of the two open at a time.* Stays next to the
  chat. **Picked by the owner.**
- *A tab like Diff or History.* More room, but it covers the chat.

**Showing the difference**

- *Counts of commits.* **Picked by the owner, for now.**
- *Rows that expand to commits, files and diffs.* Noticeably more work.

## Branches panel (desktop)

A button in the workspace header, next to Info. It replaces "Branches & Worktrees" in the project
info panel, which is removed. Opening either panel closes the other, also from the app menu. They
share the slot's width **(call)**. In a task's workspace it shows the branches of the task's project.
A folder that is not a git repository gets one line saying so **(call)**.

```
Branches                    compared with main   (refresh)
[ Search...                                              ]

fix-login              local + origin        Merged
                       worktree, no task     [Delete]
native-app             origin only           176 ahead, 2334 behind
                       6 months ago          [Create task] [Delete]
chat-tiles             local + origin        3 ahead, 1 not pushed
                       Task: Chat tiles      [Open task]
```

- One row per branch name; a local branch and `origin`'s branch of the same name share it. Newest
  commit first **(call)**. Search matches the branch and its task's title **(call)**.
- A row shows where the branch exists, its last commit's age, its task if it has one, and its worktree
  if one was left without a task. Copying the worktree path stays available, as today.
- Worktrees without a branch are listed at the bottom, for information only.
- The list appears at once from what is known locally. Opening the panel or pressing refresh then
  fetches from `origin`, drops branches deleted there, and updates the list. If `origin` cannot be
  reached, the known list stays with a short note.
- It also refreshes when a task's worktree or a branch changes through Taskflow.

### State of a branch

The base is `origin`'s default branch, else `main`, else `master`, else the branch in the main
checkout **(call)**. Both its local and its `origin` version count, because the owner often has
unpushed commits on `main`.

- **Merged:** every commit is in either version of the base, or merging the branch into one would
  change nothing. The second rule finds squash merges. `git merge-tree --write-tree <base> <branch>`
  answers it without touching files: exit 0 and a tree equal to the base's tree. Tried on git 2.54: it
  finds a squash merge, but not once `main` has changed the same lines again. Such a branch shows its
  counts, which is the safe direction.
- **Otherwise:** `N ahead, M behind`, against the version of the base that gives the smaller "ahead"
  **(call)**.
- **Against its own copy on `origin`:** `N not pushed` and `N to pull`, shown when not zero.
- When local and `origin` differ, Merged needs both of them merged. Counts use the local one **(call)**.

A check that fails shows no state for that row; it never shows Merged.

### Delete

The dialog names the branch and offers "Local branch" and "On origin" as separate checkboxes.

- Merged: both ticked. Not merged: only local ticked.
- A branch with a worktree but no task also gets a "Worktree" checkbox, ticked **(call)**. The local
  branch cannot go without it. Deleting only the worktree frees the branch, so a task can be created
  on it again.
- With only one thing to delete there are no checkboxes, just the question **(call)**.
- It says how many commits would be lost **by the current choice**, and updates with the checkboxes.
  Local only: commits that are neither in `origin`'s copy nor in the base. Both: commits not in the
  base, from either copy. A merged branch loses none.
- If the worktree has uncommitted or untracked files, the dialog warns with their number.
- Commits count as safe on `origin` only if `origin` was reached when the dialog opened. If it was not,
  the dialog says it could not check and counts them as at risk; deleting stays possible **(call)**.

Rules on the machine that does it:

- The request carries the commit the owner saw for each copy, also for a copy that stays, since the
  count relied on it. If one has moved or gone since, nothing is deleted and the panel refreshes.
  `origin` is asked directly, not through the last fetch, unless the dialog already said it could not
  be reached. Deleting on `origin` uses a push with a lease on that commit.
- Uncommitted files in the worktree are checked again; more than the owner was warned about stops it.
- `origin` goes first, then the worktree, then the local branch **(call)**. If a step fails the rest
  is not tried, so a failed push leaves the local copy. The error names what was and wasn't deleted.
- Refused whatever the client sends: the base branch, the branch in the main checkout, and any branch
  a task is using, active or archived.

### Which branches can get a task

**Only a branch without a worktree can.** Decided by the owner. The panel shows Create task on those
rows only, and the picker lists only those.

- **A task has it:** the row shows Open task. For an archived task it says so, and opens that task
  **(call)**. No Create task, no Delete.
- **It has a worktree without a task:** Delete only, as above.
- **The main checkout has it, or a worktree outside the project's `.worktrees` folder has it:** the row
  says where. No Create task, no Delete **(call)**.
- **It is the base branch:** no Create task and no Delete, even when nothing has it checked out
  **(call)**. Deleting such a task with its branch would delete the local `main`.
- A worktree whose folder is gone does not count **(call)**.

## New Task on an existing branch

The Branch field appears when "Use git worktree" is on. It defaults to "New branch", which works
exactly as today.

```
[x] Use git worktree
Branch  [ New branch                    v ]
          Search...
          native-app       origin, 6 months ago
          old-sidebar      local, 2 months ago
```

- Same order as the panel, without the merged state, and only branches that can get a task. It loads
  local knowledge first, then fetches.
- Changing the project resets it to "New branch". Subtasks never have it.
- With a branch picked, title and description are both optional. An empty title becomes the branch
  name without a leading `task/`; no title is generated. An agent started with no description opens
  without a first message **(call)**.
- Create task in the panel opens this dialog with project and branch filled in.

### What setup does

| Branch | Setup |
|--------|-------|
| Only on `origin` | Creates the local branch tracking `origin`'s, in a new worktree |
| Local, behind `origin` | New worktree, then fast-forward |
| Local, equal, ahead or diverged | New worktree, branch left as it is |

The branch keeps its name. A new worktree goes to `.worktrees/<name>`, without a leading `task/` and
made safe for a folder, with a number added when taken **(call)**. The init command runs as today.

The machine checks again when the task is created, and refuses before making a task if the branch is
unknown or cannot get one. If it does not know the branch, it fetches once and looks again **(call)**.

### Failure, restart and deletion

- The task remembers that its branch existed before it.
- Setup failure shows today's recovery screen. Deleting such a task may remove the worktree setup
  made, but never the branch, so "Delete worktree and branch" is not offered for it. Turning the
  worktree off after a failure keeps the branch too.
- A backend restart during setup continues with the same branch. It never falls back to a new
  `task/...` branch, and an interrupted setup still runs its init command. Today's resume code works
  out the folder from the `task/` prefix, so it needs changing, as does the cleanup code.
- The phone's repeated create request must treat a different branch as a different request.

## Deleting a task: worktree only

Asked for by the owner. Where deleting a worktree task offers "Also delete worktree and branch" today,
it offers three choices instead:

- **Keep worktree and branch.** The default, as today.
- **Delete worktree only.** The local branch stays, so a task can be created on it again.
- **Delete worktree and branch.** As today.

It applies to every worktree task, not only those on existing branches. There is no warning about
unpushed commits here; the owner was offered one and asked for this choice instead. In the CLI,
`task delete --delete-worktree` keeps its meaning, and `--keep-branch` added to it keeps the branch
**(call)**.

## Phone and CLI

- **Phone:** New Task gets the same Branch choice, with search, in the sheet's own style. The phone
  must be allowed to read the branch list; it gets no delete.
- **CLI:** `taskflow-cli task create [description] --branch <name> [--title] [--init]`. It turns the
  worktree on. The description may be left out. It is refused with `--subtask` or `--parent`. Both CLI
  implementations change (`taskflow-cli.sh` and `taskflow-cli-bin.ts`), with the command docs and help.

## Older machines

Desktop and phone can be connected to a machine running an older Taskflow, which would ignore the
branch and create a new one. So the Branch field shows only when that machine has answered the branch
list request. The panel then says that machine needs an update **(call)**.

An older machine would also ignore "Delete worktree only" and delete the branch as well. That choice
must not be offered, or must be refused, unless the machine is known to understand it.

## Constraints

- Git runs on the project's machine, through the backend's existing git helpers and path checks.
- Reuse and extend the existing ref listing, worktree setup and worktree removal. The removal checks
  stay in force.
- Project rules: `bun`, no `as any`, shared types reused, nothing exported without a use.
- Merge checks run per branch, so limit how many run at once. The list must not wait for them.

## Left to the builder

Message names and payloads, how the task record remembers an existing branch, component structure,
exact wording, icon, and the order of work. Desktop first is a sensible order; phone and CLI depend
only on the backend part.

## How to check it

Backend tests against real temporary repositories: each row of the setup table,
restart mid-setup, setup failure followed by delete, merged by merge, by squash and not
merged, delete of each copy and of only the worktree, a copy that moved, `origin` out of reach,
uncommitted files, every refusal, and each choice when deleting a task. UI tests for the
picker, the panel's rows and the delete dialog's counts. Then once by hand in the real app: push a
branch, delete the task with its worktree, and return to it.
