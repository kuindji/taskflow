# Section 3: push `main/`, adopt in product clones

Starts after owner gate 2 approval.

## Task 1: push `main/`

- [ ] Remove the Section 2 worktrees and stop the preview server (`devserver remove`).
- [ ] In `main/`: `git pull --ff-only` is impossible with local commits; use `git fetch origin && git rebase origin/main`, rerun `fit.ts --check`, `export.ts --check`, pen-icons `generate:check` and the Global Constraints checks, then push.

## Task 2: adopt, one clone at a time

For each of `baby-sleep/` (BST), `rookshade/`, `journal/` that the change list names:

- [ ] `git pull --ff-only` in that clone (it now has the fitted masters and pen-icons modules). Check `git status` first: other agents may have work in progress there; touch only the icon files.
- [ ] Run the exact commands Section 2 Task 1 wrote down (copy changed masters into the app's `src/assets/icons/`, run its generator; Journal: tab icons). Second run must produce no diff (BST's generator has no `--check`).
- [ ] That app's test workspace (`bun run test -- --workspace <path>`, incl. `apps/rookshade/src/pen-icons.test.ts`), typecheck, lint on changed files.
- [ ] Compare against Section 2: `git diff --stat` lists the same files the `bk-after` simulation changed.
- [ ] Commit `chore(icons): adopt fitted Pen icons` (no trailers), push (rebase on rejection).

## Task 3: record

- [ ] `handoff.md`: commits per clone. Docs in product folders (`docs/baby-sleep-tracker`, `docs/journal`) are not updated unless they quote icon sizes (grep; if they do, update in that clone's commit).
