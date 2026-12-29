# Handoff: tasks from existing branches (TSK-113)

**Next step:** section 4. The owner approved the plan on 2026-12-29, without a fourth review, to be built in chained sessions (`chain.md`).

**Base of section 4:** `f5ac374b`.

| Section | Status | Commits | Review |
|---|---|---|---|
| 1. Branch list and states | done | `0a43535d`, `2f3e5aac`, `f974c644` | Neon, round 1: `Clear with non-blocking follow-ups`; the one follow-up is fixed |
| 2. Task on a branch, worktree-only delete | done | `36ec0c71`, `9f11d03b`, `76c00272`, `3bf4b8bb`, `4abe2ac7`, `372ae30d` | Codex, rounds 1 to 3: `Changes required`; the last blocking finding fixed in `372ae30d`, the other accepted. The owner agreed on 2026-12-29 to go on without a fourth round |
| 3. Deleting branches | done | `a5f28d47`, `f5ac374b` | Neon, round 1: `Clear with non-blocking follow-ups`; the one follow-up is left for section 5, see below |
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
- `git-worktree.ts` exports `listWorktrees`. `findBranchWorktree` is in `git-branches.ts`, because it also sees a branch that is in a rebase or bisect. `372ae30d` was reviewed with section 3: no findings.
- `cleanupTaskWorktree` never removes a folder that another task has, or the old path of a worktree that was moved. Section 3's worktree removal needs the same care.
- A create request with an empty or non-string `branch` is refused: `Field "branch" must be a non-empty string`.
- `tests/api/branch-tasks.test.ts` runs create and delete over WS and REST against real repositories.
- The fixes of the plan's third review round (`e60daed2`) were checked for this section: `--track` with `set-branches --add` works in ordinary and single-branch clones.
- On the Mac under load, git tests run into the 5 s limit. They pass on `ubuntu-desktop`.

Accepted in section 2:
- A task made in a dev instance is still running its init command when the main app starts on the same data: the main app runs it again. Ordinary tasks had this before, too. Accepted by the owner.
- A negative refspec that excludes the branch: the setup fails with git's message, nothing is left behind.
- An ordinary task "x", set up in the moment between the creation and the checkout of a task on `task/x/y` that is only on `origin`: the second one's setup fails.
- A task's folder was deleted by hand, its branch is checked out nowhere, and a worktree without a task was made at that path: deleting the task with its worktree removes it. As before this section.

## From section 3

- `GIT_BRANCH_DELETE_PREVIEW` answers a `GitBranchDeletePreview`, `GIT_BRANCH_DELETE` answers `{ success: true }`. The types are in `shared`; both have their 300 s in `connection.ts`. A phone may send neither.
- The preview refuses a branch that a task has, the base and one checked out elsewhere, with `branchHoldMessage`, and an unknown one with `Branch "<b>" was not found`. The dialog has to show such an error.
- `seen` must be complete: a missing number or hash counts as changed. `seen.lost` is the number for the chosen copies: `lost.both`, `lost.local`, `lost.origin`, or 0 for only the worktree.
- With `originReached: false` the dialog must not offer `origin`: the delete refuses it. `merged` then says only that the copies known here are in the local base; `origin` may have newer commits.
- `GIT_REPO_REFS_CHANGED` with `{ projectId }` comes after every delete, also a refused one.
- Errors can have several lines when git's own reason is in them.
- Ignored files of a worktree aren't counted in `changedFiles`; they go with it.
- `GitRunOptions` has `timeoutMs`. `createBranchService` takes `git` and `pushTimeoutMs`, both optional.
- `tests/services/branch-delete.test.ts` runs everything against real repositories; it takes 25 s on `ubuntu-desktop` and a minute on the loaded Mac. All backend tests, lint and typecheck passed on `ubuntu-desktop`, but for "shows a spinner once", which is known to fail there.

## Deviations

- Section 3: tasks 1 and 2 share one commit. The preview refuses a held branch, too. Without an `origin`, nothing counts as safe there, as when it is out of reach. After the push the remote-tracking ref is deleted when git left it, which it does in a clone made for a single branch. A push that fails for another reason than time says `Nothing was deleted here. The branch on origin could not be deleted: <reason>`. A locked worktree only stops a deletion that includes the worktree. The phone's refusal is tested in `mobile-policy.test.ts`.

- Section 2: tasks 3 and 4 share one commit. Their tests against real repositories are in the new `tests/api/branch-tasks.test.ts` and in `branch-service.test.ts`. An ordinary task no longer takes `task/<name>` when that is only on `origin` and another task has it, nor a folder that is on another task's record. A task is set up only once at a time, also when a restart's resume finds it. The test of two setups racing for one name now expects that both succeed.

- Section 1: tasks 1 and 2 share one commit. The test of what a phone may send is in `mobile-policy.test.ts`, where the other ones are, not in `auth.mobile.test.ts`. `GIT_BRANCH_STATES` has the 120 s limit on the desktop, too.
