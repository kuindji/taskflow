# Handoff: tasks from existing branches (TSK-113)

**Next step:** section 2. The owner approved the plan on 2026-12-29, without a fourth review, to be built in chained sessions (`chain.md`).

**Base of section 2:** `f974c644`.

| Section | Status | Commits | Review |
|---|---|---|---|
| 1. Branch list and states | done | `0a43535d`, `2f3e5aac`, `f974c644` | Neon, round 1: `Clear with non-blocking follow-ups`; the one follow-up is fixed |
| 2. Task on a branch, worktree-only delete | open | | |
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

## Deviations

- Section 1: tasks 1 and 2 share one commit. The test of what a phone may send is in `mobile-policy.test.ts`, where the other ones are, not in `auth.mobile.test.ts`. `GIT_BRANCH_STATES` has the 120 s limit on the desktop, too.
