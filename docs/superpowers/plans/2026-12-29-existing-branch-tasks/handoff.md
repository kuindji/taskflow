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

## Deviations

None yet.
