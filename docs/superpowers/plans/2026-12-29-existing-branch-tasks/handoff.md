# Handoff: tasks from existing branches

**Next step:** section 1, once the owner has approved the plan.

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

- Codex reviewed the plan on 2026-12-29: round 1 `Changes required`, eight findings, all fixed in the plan.
- Tried on git 2.54: a plain `fetch --prune` with `fetch.pruneTags` deletes local tags, the explicit refspec doesn't; a push with a stale lease is refused; `update-ref -d` with another hash is refused; with a tag of the same name, `worktree add <path> <branch>` checks out the branch.

## Deviations

None yet.
