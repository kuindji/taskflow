# 4. Desktop: New Task and Delete task

**Files**
- Create: `packages/ui/src/hooks/useBranches.ts`, `packages/ui/src/components/sidebar/BranchPicker.tsx`, both with tests
- Modify: `components/sidebar/NewTaskDialog.tsx`, `TaskCreationDialogHost.tsx`, `pending-task-starts.ts`, `TaskCard.tsx`, `stores/task-creation-store.ts`, `stores/task-store.ts`
- Test: the files' own tests, plus a new `NewTaskDialog.branch.test.tsx` and `TaskCard.delete.test.tsx`

**Consumes:** `MSG.GIT_BRANCHES`, `GitBranchesResult`, `branchTaskTitle`, `TaskCreatePayload.branch`, `TaskDeletePayload.deleteWorktreeOnly`, `isUnsupportedRequest`, `GIT_REPO_REFS_CHANGED`.

**Produces**

```ts
// useBranches.ts
interface BranchesView {
    status: "loading" | "ready" | "unsupported" | "error";
    result: GitBranchesResult | null;
    error: string | null;
    /** Asking origin. */
    refreshing: boolean;
    refresh(): void;
}
/** Null project: nothing is asked. */
function useBranches(project: { backendId: string; id: string } | null, reloadKey?: string): BranchesView;

// task-creation-store.ts
branch: string | null;
requestNewTaskOnBranch(projectId: string, branch: string): void;

// task-store.ts
deleteTask(task, options?: { worktree?: "worktree" | "worktree-and-branch" }): Promise<void>;
```

## Task 1: `useBranches`

Asks without `fetch`, shows that, then asks with `fetch: true` and replaces it. If the second one fails, the first stays. A changed project or `reloadKey`, or `GIT_REPO_REFS_CHANGED` from the same machine, reloads; the last two without fetching. Answers to an earlier question are dropped.

- [ ] Write the failing tests with `startTestServer`: both answers appear in order; a late first answer doesn't replace the second; project A's late answer isn't shown for B; `No handler for message type: git:branches` gives `unsupported`; a failed fetch keeps the list with `status: "ready"`.
- [ ] Run, implement, run; expect a pass. Commit with Task 2.

## Task 2: the picker in New Task

`BranchPicker({ view, value, onChange })`: a trigger that looks like a `SelectTrigger`, opening a `Popover` with a search `Input` and the list. First "New branch", then branches with `hold === null`: name, and `origin` or `local`, with the age. Arrow keys, Enter and Escape work; Escape closes only the popover. A note "Could not reach origin" shows when `originReached` is false.

In `NewTaskDialog`:
- The Branch field sits under the worktree switch. It shows only with the switch on, not for a subtask, and with `view.status === "ready"` and `isGitRepo`, or when a branch came with the request.
- Changing the project sets "New branch". The branch from the store is set on opening, like `prefill`, and cleared on closing.
- With a branch, the description isn't needed, and the title's placeholder is `branchTaskTitle(branch)`.
- With the switch turned off, no branch is sent, and the description is needed again.
- `NewTaskSubmission.branch?: string` goes to `createTask`. An empty description starts the agent with no first message: `data.description || undefined` in both places in `TaskCreationDialogHost`; `PendingTaskStart.description` becomes optional.
- `createTask` in `task-store` with a `branch` first asks `GIT_BRANCHES` without fetching, on the same connection. `isUnsupportedRequest`: it throws `Update Taskflow on this machine to use an existing branch.` and sends no create. An older machine would ignore the branch and make a new one.

- [ ] Write the failing tests:
  - only free branches are offered; search `log` finds `fix-login`
  - picking one and submitting with nothing else sends `{ worktree: true, branch: "task/fix-login", description: "" }`
  - project change, switch off, subtask, unsupported machine: no `branch` in the request
  - `requestNewTaskOnBranch("p1", "task/fix-login")` opens with it picked, and the next plain New Task has "New branch"
  - a refusal from the machine is shown and the draft stays
  - opened with a branch on a machine that answers `No handler for message type: git:branches`: the error above, and no create was sent
  - an agent chosen, no description: once the worktree is ready it starts without a prompt
- [ ] Run, implement, run; expect a pass. Commit `feat(ui): start a task on an existing branch`.

## Task 3: Delete task

In `TaskCard.tsx` a `Select` replaces the switch, labelled "Worktree" with the branch name beside it: "Keep worktree and branch" (chosen on every opening), "Delete worktree only", "Delete worktree and branch". For `existingBranch` with no `path` the last one is left out. `worktree` sends `{ deleteWorktreeOnly: true }` without `deleteWorktree`; `worktree-and-branch` sends `{ deleteWorktree: true }`.

- [ ] Write the failing tests: each choice's exact payload; two choices for a failed setup on an existing branch; no field where the switch wasn't shown before; reopening is back to "Keep".
- [ ] Run, implement, run. Then typecheck and lint; expect a pass. Commit `feat(ui): choose what happens to a deleted task's worktree`.
