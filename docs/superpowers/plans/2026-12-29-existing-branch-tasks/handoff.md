# Handoff: tasks from existing branches (TSK-113)

**Next step:** section 1. The owner approved the plan on 2026-12-29, without a fourth review, to be built in chained sessions (`chain.md`).

**Base of section 1:** the last commit that touches `chain.md`.

| Section | Status | Commits | Review |
|---|---|---|---|
| 1. Branch list and states | open | | |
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

## Deviations

None yet.
