# Section 3: push `main/`, adopt in product clones

Starts after owner gate 2 approval (push and the red window between push and adoption). Run Tasks 1 and 2 in one session, back to back, to keep that window short.

## Task 1: push `main/`

- [ ] Remove the Section 2 worktrees and stop the preview server (`devserver remove`).
- [ ] In `main/`: `git pull --ff-only` is impossible with local commits; use `git fetch origin && git rebase origin/main`, rerun `fit-references.ts --check`, `fit.ts --check`, `export.ts --check`, pen-icons `generate:check` and the Global Constraints checks.
- [ ] Before pushing: compare the rebased HEAD's input tree hashes with `reviews/gate2-outputs.json`. Any relevant input changed: don't push; stop and notify the owner (recapture needed). Otherwise, for consumers with recorded outputs, replay Section 2 Task 1's adoption in a fresh scratch worktree of the rebased HEAD (covered by the gate-1 approval; never committed; removed afterwards) and compare every output's sha256; any mismatch: don't push, investigate. Then push (on a rejected push, repeat this task from the rebase).

## Task 2: adopt, one clone at a time

For each of `baby-sleep/` (BST), `rookshade/`, `journal/` that the change list names:

- [ ] `git pull --ff-only` in that clone (it now has the fitted masters and pen-icons modules). Check `git status` first: other agents may have work in progress there; touch only the icon files.
- [ ] Run the exact commands Section 2 Task 1 wrote down (copy changed masters into the app's `src/assets/icons/`, run its generator; Journal: tab icons). Second run must produce no diff (BST's generator has no `--check`).
- [ ] That app's test workspace (`bun run test -- --workspace <path>`, incl. `apps/rookshade/src/pen-icons.test.ts`), typecheck, lint on changed files.
- [ ] Compare against Section 2: every changed path and its sha256 match `reviews/gate2-outputs.json` for this consumer, and no other path changed. A mismatch whose cause is an upstream change to the app's generator or icon inputs since gate 2 (compare the recorded input tree hashes): stop, don't commit, notify the owner (recapture needed). Any other mismatch: investigate before committing. Consumers the owner chose to adopt unpreviewed (gate 2): record their output hashes in `reviews/gate2-outputs.json` instead.
- [ ] Commit `chore(icons): adopt fitted Pen icons` (no trailers), push (rebase on rejection).

## Task 3: record

- [ ] `handoff.md`: commits per clone. Docs in product folders (`docs/baby-sleep-tracker`, `docs/journal`) are not updated unless they quote icon sizes (grep; if they do, update in that clone's commit).
