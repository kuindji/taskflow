# 6. CLI, phone and the real check

**Files**
- Modify: `packages/backend/src/services/taskflow-cli.sh`, `taskflow-cli-bin.ts`, `taskflow-cli-task-commands.md`; `packages/ui/src/components/AgentOperationsHelpDialog.tsx` if its text needs it
- Modify: `packages/mobile-core/src/task-launch-flow.ts`, `packages/mobile/src/sidebar/NewTaskSheet.tsx`; create `packages/mobile/src/sidebar/BranchPicker.tsx`
- Test: `packages/backend/tests/services/taskflow-cli-task-create.test.ts`, `taskflow-cli.test.ts`; `packages/mobile-core/src/task-launch-flow.test.ts`; `packages/mobile/src/sidebar/BranchPicker.test.tsx`

**Consumes:** REST `branch` and `deleteWorktreeOnly` (section 2); `MSG.GIT_BRANCHES` (section 1); `branchTaskTitle`.

## Task 1: CLI

```
taskflow-cli task create [description] [--title <title>] [--worktree] [--branch <name>] [--init <command>] [--subtask | --parent <taskId>]
taskflow-cli task delete [--delete-worktree [--keep-branch]]
```

- A first argument starting with `--` is an option, not the description. No description and no `--branch`: the usage line, exit 1.
- `--branch` sends `"worktree":true,"branch":"<name>"`, and `"description":""` when there is none. Without a name: usage, exit 1. With `--subtask` or `--parent`: `Error: --branch is not allowed when creating a subtask`, exit 1.
- `--keep-branch` sends `{"deleteWorktreeOnly":true}`. Without `--delete-worktree`: `Error: --keep-branch needs --delete-worktree`, exit 1, and the task isn't deleted.
- The machine's refusal is printed, exit 1, as for other create errors.
- The script also runs under `dash`: no bare `shift` without arguments.

- [ ] Write the failing tests, each against both implementations: every line above, and a branch name with a quote in it.
- [ ] Run `bun test packages/backend/tests/services/taskflow-cli-task-create.test.ts packages/backend/tests/services/taskflow-cli.test.ts`, implement both, run; expect a pass. Update the command docs. Commit `feat(cli): create a task on an existing branch`.

## Task 2: phone

- `TaskLaunchInput.branch: string | null`. With one, the payload has `branch`, and `description` may be empty; it isn't filled with the title then. `retry` sends the same branch.
- With a branch, every create and every retry first asks `GIT_BRANCHES` without fetching. If that is refused as unsupported (`isUnsupportedRequest` knows both answers), the flow goes to `create-failed` with `Update Taskflow on this machine to use an existing branch.` and sends no create. Any other failure is `create-failed`, too. The create itself then gets 120 s, as on desktop: it can wait behind a delete in the same repository.
- In `NewTaskSheet` a row "Branch" under the Worktree switch, with "New branch" or the name. It opens `BranchPicker` as a second view inside the same `Modal`, with a search `Field` and the list of branches with `hold === null`. A second `Modal` or the `Dropdown` won't do: the list is long and needs search.
- The list is asked for like on desktop: first without `fetch`, then with. The row shows only when the machine answered and it is a git repository. A changed project sets "New branch".
- With a branch, title and description may both be empty.

- [ ] Write the failing tests: the payload with a branch and without; retry; only free branches; search; the row is missing on `No handler for message type: git:branches` and on `Message type "git:branches" is not permitted for mobile`; a retry against such a machine sends no create; a project change resets.
- [ ] Run each file on its own, implement, run; expect a pass. Typecheck both packages. Commit `feat(ios): start a task on an existing branch`.
- [ ] Look at it once in a simulator opened with `taskflow-cli sim open`, and close it.

## Task 3: the real check

A dev backend and UI with sandboxed data, and a scratch repository with a bare `origin`. Not the owner's data or repositories.

- [ ] New worktree task, commit, push, delete the task with "Delete worktree and branch". The branch is in the panel as "origin". Create task on it: the commit is there, `git status` is clean, and pushing works without setting an upstream.
- [ ] Delete the task with "Delete worktree only": the branch is free, a task can be created on it.
- [ ] Delete the task and keep both: the row says "worktree, no task". Delete only the worktree: the branch is free.
- [ ] Squash-merge a branch into `main`: "Merged". Delete both copies: gone from `git branch -a` and from the bare repository.
- [ ] Move the bare repository away, refresh: the list stays, with the note.
- [ ] `taskflow-cli task create --branch <name>` in that sandbox.
- [ ] Remove the scratch repository and the sandbox. Write what wasn't checked in `handoff.md`.
