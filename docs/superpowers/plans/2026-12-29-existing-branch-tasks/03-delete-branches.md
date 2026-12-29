# 3. Deleting branches

**Files**
- Modify: `packages/shared/src/types/git.ts`, `types/ws.ts`, `constants.ts`
- Modify: `packages/backend/src/services/git-branches.ts`, `git-helpers.ts`, `branch-service.ts`, `handlers/git.ts`; `packages/ui/src/lib/connection.ts`
- Test: `packages/backend/tests/services/branch-delete.test.ts`, `tests/handlers/git.test.ts`

**Consumes:** `readBranches`, `fetchOrigin`, the merged check (section 1); `exclusive`, `branchHoldMessage`, `findBranchWorktree` (section 2); `removeWorktree`, `status` of `GitService`.

**Produces**

```ts
// shared/types/git.ts
export interface GitBranchDeletePreview {
    local: string | null;
    origin: string | null;
    originReached: boolean | null;
    merged: boolean;
    worktree: { path: string; changedFiles: number } | null;
    /** Commits lost by deleting only the local copy, only origin's, or both. */
    lost: { local: number; origin: number; both: number };
}
// shared/types/ws.ts
export interface GitBranchDeletePreviewPayload { projectId: string; branch: string }
export interface GitBranchDeletePayload {
    projectId: string;
    branch: string;
    remove: { worktree: boolean; local: boolean; origin: boolean };
    /** What the preview said. */
    seen: Pick<GitBranchDeletePreview, "local" | "origin" | "originReached"> & {
        changedFiles: number;
        /** The number shown for the chosen copies; 0 for only the worktree. */
        lost: number;
    };
}
// constants.ts
GIT_BRANCH_DELETE_PREVIEW: "git:branch-delete-preview", GIT_BRANCH_DELETE: "git:branch-delete"
// Both get 300 s in REQUEST_TIMEOUTS of packages/ui/src/lib/connection.ts: they wait for origin.

// branch-service.ts
deletePreview(projectId: string, branch: string): Promise<GitBranchDeletePreview>;
deleteBranch(payload: GitBranchDeletePayload): Promise<void>;
```

## Task 1: the preview

It fetches first. Bases are both versions of the base, as in section 1, but only the local one when `originReached` is false: nothing on `origin` counts as safe then. The same bases decide `merged` and `lost` here. A copy that is merged loses nothing. Otherwise `rev-list --count`:

| Choice | Counted | Not counted |
|---|---|---|
| local | local copy | bases, and `origin`'s copy if `originReached` is true |
| origin | `origin`'s copy | bases, local copy |
| both | the copies that aren't merged | bases |

A copy that doesn't exist counts 0. `changedFiles` is staged plus unstaged plus untracked, each file once.

- [ ] Write the failing tests in `branch-delete.test.ts`:
  - merged, and squash-merged: all 0, `merged: true`
  - 3 own commits, all pushed: `{ local: 0, origin: 0, both: 3 }`
  - 3 own commits, 1 not pushed: `{ local: 1, origin: 0, both: 3 }`
  - only local, 2 commits: `{ local: 2, origin: 0, both: 2 }`; only on `origin`: `{ local: 0, origin: 2, both: 2 }`
  - all pushed, `origin` out of reach: `originReached: false`, `local: 3`; the same when they are merged into `origin/main` but not into local `main`
  - the branch was deleted on `origin` by someone else: `origin: null`, `local: 3`
  - a worktree without a task with one changed and one untracked file: `changedFiles: 2`
- [ ] Run, implement, run; expect a pass. Commit `feat(git): say what deleting a branch would lose`.

## Task 2: the delete

Inside `exclusive`. It makes the preview again, fetch included, and compares. All of this comes before the first change:

1. Refused for a hold of kind `task`, `base` or `elsewhere`, with `branchHoldMessage`. Nothing chosen, or a copy chosen that doesn't exist: `Nothing to delete`.
2. A worktree exists, `local` is chosen and `worktree` isn't: `Branch "<b>" is checked out in <path>`. A locked worktree: `The worktree <path> is locked`. A worktree in the middle of a rebase or bisect, whatever is chosen: `The worktree <path> is in the middle of a rebase`, or `... of a bisect`: it can have commits that no branch has.
3. `seen.originReached` is true and the new preview didn't reach it, or `origin` is chosen and it wasn't reached: `Could not reach origin. Nothing was deleted.`
4. Compared with `seen`: `local` or `origin` differs, or the loss for the chosen copies or `changedFiles` is higher: `Branch "<b>" has changed. Nothing was deleted.` The loss covers a base that moved.

Then, in this order, stopping at the first failure:
- origin: `push --no-verify --force-with-lease=refs/heads/<b>:<hash> origin :refs/heads/<b>`, at most 60 s. Out of time: `Could not confirm that origin deleted the branch. Nothing was deleted here.`
- worktree: look again, because the push took time: `findBranchWorktree` still answers that path, the local hash is the same, `changedFiles` isn't higher, and the loss for the chosen copies, counted by their hashes against the bases as they are now, isn't higher. Then `removeWorktree`
- local: the loss once more, and `findBranchWorktree` answers null (it knows a branch in a rebase, see section 1). Then `update-ref --no-deref -d refs/heads/<b> <hash>`, which refuses a branch that moved, and `config --remove-section branch.<b>`, whose failure is ignored. Not `branch -D`: it deletes whatever the branch points to by then

A failure after the first step says what is done: `Deleted on origin. The worktree could not be removed: <reason>`, `Deleted on origin and removed the worktree. The local branch could not be deleted: <reason>`, and the same without the parts that weren't chosen. Broadcast `GIT_REPO_REFS_CHANGED` with the project's ID afterwards, also after a failure.

- [ ] Write the failing tests:
  - each single choice and all three together remove exactly that
  - only the worktree: afterwards `hold` is null
  - a tag of the same name survives, locally and on `origin`
  - `origin` got a new commit after the preview: refused, both copies there; also when only `local` was chosen
  - a new local commit, and a new changed file, after the preview: refused
  - merged into an unpushed local `main` at the preview, then `main` was reset: refused; reset during the push: `origin`'s copy is gone, the local branch is there, and the error says so
  - a worktree without a task stopped in a rebase: the preview has that worktree, and every choice is refused, also after `commit --amend` left it clean
  - a push that hangs (a `pre-receive` hook that sleeps, with a short limit passed in by the test): the message above, and the queue goes on
  - during the push (a `pre-receive` hook that does it) the worktree gets a commit, or a first untracked file: `origin`'s copy is gone, the worktree and the local branch are there, and the error says so
  - `origin` out of reach after a preview that reached it: refused. Preview that didn't reach it, local only: works
  - `origin` refuses the push (a `pre-receive` hook that fails): local copy and worktree still there
  - locked worktree with everything chosen: refused, `origin`'s copy still there
  - a task's branch, an archived task's, the base, the main checkout's: refused
- [ ] Run, implement, register both messages, run. Then typecheck and lint; expect a pass. A phone is refused both (`auth.mobile.test.ts`). Commit `feat(git): delete branches locally and on origin`.
