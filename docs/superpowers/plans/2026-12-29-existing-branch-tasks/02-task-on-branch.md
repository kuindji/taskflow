# 2. Task on a branch, and deleting only a worktree

**Files**
- Modify: `packages/shared/src/types/task.ts`, `types/ws.ts`; create `packages/shared/src/utils/branch-task-title.ts` with its test
- Modify: `packages/backend/src/services/branch-service.ts`, `git-worktree.ts`, `git-service.ts`, `worktree-setup.ts`, `task-worktree-cleanup.ts`, `handlers/task.ts`, `api/routes/task-routes.ts`, `index.ts`
- Test: `tests/services/branch-service.test.ts`, `git-worktree.test.ts`, `worktree-setup.test.ts`, `tests/handlers/task.test.ts`, `tests/api/routes.test.ts`, `tests/api/task-worktree-cleanup.test.ts`

**Consumes:** `createBranchService`, `readBranches`, `fetchOrigin`, `GitBranchHold` (section 1).

**Produces**

```ts
// TaskWorktree
/** The branch was there before the task: a failed setup never deletes it. */
existingBranch?: true;
/** Where setup puts the worktree, saved before it is made. Gone once `path` is set. */
setupPath?: string;

// TaskCreatePayload
/** Start on this existing branch instead of a new one. Needs `worktree`. */
branch?: string;
// TaskDeletePayload
/** Remove the worktree, keep the branch. Sent without `deleteWorktree`, so an older backend keeps both. */
deleteWorktreeOnly?: boolean;

/** "task/fix-login" -> "fix-login" */
function branchTaskTitle(branch: string): string;

// branch-service.ts
/** Runs `create` if the branch can get a task, one at a time per repository. Throws the reason otherwise. */
withFreeBranch<T>(projectId: string, branch: string, create: () => Promise<T>): Promise<T>;
/** The same queue, by `repoIdentity`, for setup and section 3. */
exclusive<T>(projectId: string, work: () => Promise<T>): Promise<T>;
/** Why a branch can't get a task; also what section 3 refuses with. */
function branchHoldMessage(branch: string, hold: GitBranchHold): string;

// git-worktree.ts, and as GitService methods
addWorktreeForBranch(repoPath: string, branch: string, worktreePath: string): Promise<void>;
/** Fast-forwards the branch checked out there if origin's copy is strictly ahead; otherwise does nothing. */
fastForwardToOrigin(worktreePath: string, branch: string): Promise<void>;
findBranchWorktree(repoPath: string, branch: string): Promise<string | null>;
```

## Task 1: check out an existing branch

`addWorktreeForBranch`:
- the branch is registered at a folder that is gone: `worktree prune` first
- local copy: `worktree add -- <path> <branch>`; only on `origin`: `worktree add --track -b <branch> -- <path> refs/remotes/origin/<branch>`. In a single-branch clone that fails unless `remote.origin.fetch` covers the branch, so when no configured refspec does, run `remote set-branches --add origin <branch>` first (tried: `@{upstream}` and the ahead count work then)

`fastForwardToOrigin` uses `merge --ff-only refs/remotes/origin/<branch>`. Setup calls it after the checkout, as its own step.

- [ ] Write the failing tests in `git-worktree.test.ts`:
  - only on `origin`: HEAD equals `origin`'s hash and `branch@{upstream}` is `origin/<branch>`
  - in a `--single-branch` clone after `fetchOrigin`: works, `branch@{upstream}` is `origin/<branch>`, and after a new commit `GitService.status` says `ahead: 1`, which the Push button needs
  - local 2 behind: HEAD is `origin`'s hash. Local ahead, and diverged: the local hash is unchanged
  - a tag of the same name on another commit: the branch is checked out, not detached
  - its old worktree folder was deleted by hand: works
  - checked out elsewhere: rejects, and no folder is left at the new path
  - `findBranchWorktree` returns the path, and null for a free branch or a missing folder
- [ ] Run, implement, run; expect a pass. Commit `feat(git): check out an existing branch in a worktree`.

## Task 2: setup

In `worktree-setup.ts`, a task with `existingBranch` has `branch` set and `path` null from the start.

- Choosing the folder and checking out run inside `exclusive`, for every worktree task, so two tasks never choose the same one. The init command runs outside it.
- The folder is `slugify(branchTaskTitle(branch))`, or `task-<id8>` when that is empty, with `-2`, `-3` while the folder exists. It is saved as `setupPath` before the checkout. No `task/` branch is ever made for such a task, and `branchExists` isn't asked.
- A worktree is this task's own only if `findBranchWorktree` answers exactly its `setupPath`. Then this is a resumed setup: no checkout. `fastForwardToOrigin` and the init command follow, as after a new checkout.
- The branch is checked out anywhere else: setup fails with `Branch "<b>" is checked out in <path>`, and that worktree is left alone.
- `resumePendingWorktrees` sends these tasks through `createWorktreeForTask` and passes the saved init command. For other tasks nothing changes.
- Every `TaskWorktree` this file writes for such a task keeps `existingBranch: true` and `branch`, and `setupPath` until `path` is set.
- A task deleted during setup: remove the worktree, keep the branch (`removeUnusedWorktree` gets that choice).
- `TASK_DISABLE_FAILED_WORKTREE` writes a fresh worktree object already, so the flag goes away there.

- [ ] Write the failing tests in `worktree-setup.test.ts`, against real repositories:
  - `task/fix-login` gives `.worktrees/fix-login`, `branch: "task/fix-login"`, `existingBranch: true`, and the init command ran there
  - `feature/a` and `feature-a`, set up at the same time, get two folders; `Fix/Ärger` works
  - checkout fails: `setupError` set, `branch` and `existingBranch` kept, branch still there
  - stopped after the task was saved, before checkout: resume uses the same branch, and no `task/*` branch appears
  - stopped after checkout: resume keeps that folder and runs the init command, also for a folder named `feature-a-2`
  - stopped between checkout and fast-forward: after the resume HEAD is `origin`'s commit
  - stopped before checkout, then the owner made a worktree for the branch at `.worktrees/mine`: setup fails with the message, no init command ran in `mine`, and deleting the task with its worktree leaves `mine` and its files
  - deleted during setup: folder gone, branch there
- [ ] Run, implement, run; expect a pass. Commit `feat(tasks): set up a worktree on an existing branch`.

## Task 3: create

- `withFreeBranch` looks the branch up; unknown: `fetchOrigin`, look again. The fetch happens before joining the queue. `TASK_CREATE` gets 120 s in `REQUEST_TIMEOUTS`. Reasons:
  - `Branch "<b>" was not found`
  - `Branch "<b>" is used by the task "<title>"`, or `... by the archived task "<title>"`
  - `Branch "<b>" is checked out in <path>`
  - `Branch "<b>" is the project's main branch`
- WS and REST create: `branch` is trimmed. With `parentId`: `A subtask shares its parent's worktree`. Without `worktree`: `A branch needs a worktree`. Both 400 over REST; a reason from `withFreeBranch` is 409.
- The task is created inside `withFreeBranch` with `{ enabled: true, path: null, branch, existingBranch: true, pr: null }`. No title: `branchTaskTitle(branch)`, so no title is generated. An empty description is allowed only with a branch.
- The setup itself starts after the queue is released.
- `branch` joins the `createId` fingerprint.

- [ ] Write the failing tests:
  - handler: free branch gives the task with that branch and title `fix-login`; a given title wins; the title generator isn't called
  - each refusal, by its exact message, and no task was stored
  - two creates on one branch at once: one task, one refusal; the same through two projects in one repository
  - only on `origin` and not fetched yet: works
  - the same `createId` with another branch is refused as a different request; with the same branch it returns the first task
  - REST: 201, 400 and 409 cases; no description and no branch is still 400
- [ ] Run, implement, run; expect a pass. Commit `feat(tasks): create a task on an existing branch`.

## Task 4: delete a task

`cleanupTaskWorktree(task, mode, deps)` with `mode: "keep" | "worktree" | "worktree-and-branch"`. Handler and REST map `deleteWorktree: true` to `worktree-and-branch`, else `deleteWorktreeOnly: true` to `worktree`.

- The branch stays in mode `worktree`, and always for `existingBranch` with no `path`.
- A failed setup's folder is `setupPath` when `existingBranch` is set, and it is removed only if `findBranchWorktree` answers exactly that path; otherwise the folder comes from the `task/` prefix, as today.
- The task's record is gone before the cleanup, so the cleanup runs inside `exclusive`, and it keeps the branch if another task has it by then. Nothing in the queue may wait for a task's removal lock.
- `GIT_REPO_REFS_CHANGED` goes out for both modes.

- [ ] Write the failing tests in `task-worktree-cleanup.test.ts`, over WS and REST:
  - `deleteWorktreeOnly`: folder gone, branch there; `deleteWorktree`: both gone; neither: both there
  - after a successful setup on an existing branch, `deleteWorktree` deletes the local branch, and `origin`'s stays
  - failed setup on an existing branch with `deleteWorktree`: folder gone, branch there
  - a create on the same branch while the cleanup is between removing the worktree and deleting the branch: refused as not found, and no task was stored; a branch another task got before the cleanup began stays
- [ ] Run, implement, run. Then the section's test files, `bun run typecheck` and lint; expect a pass. Commit `feat(tasks): delete only a task's worktree`.
