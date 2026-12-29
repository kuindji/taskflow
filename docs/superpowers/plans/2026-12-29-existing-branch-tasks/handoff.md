# Handoff: tasks from existing branches (TSK-113)

**Next step:** STOPPED, the owner decides. Section 2 is built and its tests pass, but its third review round ended in `Changes required`, which is the limit. Two findings are left, both read in the code and confirmed, neither fixed:

1. A task's worktree was moved by hand, someone made another worktree without a task at the old path, and the moved one is in the middle of a rebase. Deleting the task with its worktree then removes the other worktree with its uncommitted files. Without the rebase it is refused. Fix: let `findBranchWorktree` also see a branch in a rebase, as `readWorktrees` in `git-branches.ts` does.
2. A task made in a dev instance is still running its init command when the main app starts: the main app runs the init command again. Only with a dev instance on the same data, and ordinary worktree tasks had this before, too.

Recommended: fix 1, accept 2, and go on with section 3 (owner's word needed: accept, or allow a fourth review round).

The owner approved the plan on 2026-12-29, without a fourth review, to be built in chained sessions (`chain.md`).

**Base of section 2:** `f974c644`. **Base of section 3:** `4abe2ac7`, or the last fix of section 2.

| Section | Status | Commits | Review |
|---|---|---|---|
| 1. Branch list and states | done | `0a43535d`, `2f3e5aac`, `f974c644` | Neon, round 1: `Clear with non-blocking follow-ups`; the one follow-up is fixed |
| 2. Task on a branch, worktree-only delete | built, review not clear | `36ec0c71`, `9f11d03b`, `76c00272`, `3bf4b8bb`, `4abe2ac7` | Codex, rounds 1 to 3: `Changes required` (5, 3 and 2 findings); two left, above |
| 3. Deleting branches | open | | |
| 4. Desktop: New Task and Delete task | open | | |
| 5. Desktop: Branches panel | open | | |
| 6. CLI, phone and the real check | open | | |

## Facts

- `git merge-tree --write-tree` was tried on git 2.54: it finds a squash merge, exits 1 on a conflict, and takes about 40 ms per branch in this repo.
- The owner's rule: only a branch without a worktree can get a task. No worktree is ever taken over.
- Read `~/.agents/ANNOUNCEMENTS.md` before choosing a reviewer. The model that wrote a section doesn't review it.

- Codex reviewed the plan on 2026-12-29: round 1 `Changes required`, eight findings; round 2 `Changes required`, gaps in five of the fixes and three new ones. Round 3 `Changes required`, five narrow points. All fixed in the plan but one of round 2, which is under "Accepted" in the index. **The fixes after round 3 were not reviewed again**: look at them in the reviews of sections 2, 3 and 6.
- Tried on git 2.54: a plain `fetch --prune` with `fetch.pruneTags` deletes local tags, the explicit refspec doesn't; without `--refmap=` a configured refspec can still move a local branch; `worktree add --track` fails for a branch outside the configured refspec, and works after `remote set-branches --add`; `update-ref --no-deref -d` refuses a wrong hash but not a branch in a rebase; a push with a stale lease is refused; with a tag of the same name, `worktree add <path> <branch>` checks out the branch.

## From section 1

- `services/git-branches.ts` exports `readBranches`, `readBranchStates`, `fetchOrigin` and `repoIdentity`; the types and small helpers there are not exported yet. `worktrees` in its result leaves out prunable ones, and has `branch` filled in during a rebase or bisect.
- `services/branch-service.ts` exports `createBranchService` and the type `BranchService`. `index.ts` creates it inline in the `registerGitHandlers` call: move it to a constant when a second user needs it. `createTaskFinder` finds a branch's task, an active one before an archived one, and its own branch before a worktree that was switched to it.
- A timeout while asking git throws; it never counts as "not a repository" or "no such branch".
- `packages/backend/tests/git-repo.ts` has `createRepoWithOrigin()` for tests: a repository, its bare `origin` and a second clone, with commits a minute apart.
- The phone has no table of timeouts: section 6 passes 120 s as the third argument of `sendRequest` for `GIT_BRANCHES`.
- `ubuntu-desktop` runs typecheck, lint and all backend tests in about a minute when split in parts. One test fails there and not on the Mac, also without these changes: `update-runner.test.ts`, "shows a spinner once". `ikpro` has no `bun` on its path.

## From section 2

- `branch-service.ts` also has `exclusive`, `withFreeBranch`, `isUsedByTask` (a branch) and `isFolderUsedByTask` (a worktree's folder), and exports `branchHoldMessage` and `requestedBranch` (checks `branch` of a create request, for WS and REST). `index.ts` has one instance, `branches`; there must only be one, as the queue lives in it.
- `exclusive` can't be nested: work in the queue that calls it again waits forever. A task's delete waits for the queue while it has the task's lock.
- A refusal is a `ConflictError`, 409 over REST.
- `git-worktree.ts` exports `listWorktrees`. `findBranchWorktree` doesn't see a branch that is in a rebase; `readBranches` does.
- `cleanupTaskWorktree` never removes a folder that another task has, or the old path of a worktree that was moved. Section 3's worktree removal needs the same care.
- A create request with an empty or non-string `branch` is refused: `Field "branch" must be a non-empty string`.
- `tests/api/branch-tasks.test.ts` runs create and delete over WS and REST against real repositories.
- The fixes of the plan's third review round (`e60daed2`) were checked for this section: `--track` with `set-branches --add` works in ordinary and single-branch clones.
- On the Mac under load, git tests run into the 5 s limit. They pass on `ubuntu-desktop`.

Accepted in section 2:
- A negative refspec that excludes the branch: the setup fails with git's message, nothing is left behind.
- An ordinary task "x", set up in the moment between the creation and the checkout of a task on `task/x/y` that is only on `origin`: the second one's setup fails.
- A task's folder was deleted by hand, its branch is checked out nowhere, and a worktree without a task was made at that path: deleting the task with its worktree removes it. As before this section.

## Deviations

- Section 2: tasks 3 and 4 share one commit. Their tests against real repositories are in the new `tests/api/branch-tasks.test.ts` and in `branch-service.test.ts`. An ordinary task no longer takes `task/<name>` when that is only on `origin` and another task has it, nor a folder that is on another task's record. A task is set up only once at a time, also when a restart's resume finds it. The test of two setups racing for one name now expects that both succeed.

- Section 1: tasks 1 and 2 share one commit. The test of what a phone may send is in `mobile-policy.test.ts`, where the other ones are, not in `auth.mobile.test.ts`. `GIT_BRANCH_STATES` has the 120 s limit on the desktop, too.
