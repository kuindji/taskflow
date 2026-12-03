# Section 3: push `main/`, adopt in product clones

Starts after owner gate 2: push approved, the red window between push and adoption accepted, and **every consumer the change list names has a route** (captured and approved, or "adopt unpreviewed" picked by the owner). A consumer without a route blocks the push. Run Tasks 1 and 2 in one session, back to back, to keep that window short.

## Adoption recipe

Fixed here, used by Section 2 (simulation in `bk-after`), Task 1 (replay) and Task 2 (real adoption). Run from the BearingKind checkout root; `<ids>` = the change list's ids for that consumer, `<master>` = the master path the change list records for each app copy (`assets/baby-sleep-tracker/icons/<id>.svg`, or `assets/baby-sleep-tracker/icons/rookshade/<id>.svg` for Rookshade marks).

- **BST:** for each id whose `apps/baby-sleep-tracker/src/assets/icons/<id>.svg` exists: `cp <master> apps/baby-sleep-tracker/src/assets/icons/<id>.svg`. Then `bun run --cwd apps/baby-sleep-tracker assets:pen-icons` (sources, tab and watch PNGs). No `--check` exists: a second run must leave `git status` unchanged.
- **Rookshade:** same copy rule into `apps/rookshade/src/assets/icons/`; `bun run --cwd apps/rookshade assets:pen-icons`, then `assets:pen-icons:check`.
- **Journal:** only if a tab id changed: `bun run --cwd packages/journal-app generate:tab-icons`, then `generate:tab-icons:check` (the app reads `@mobile-apps/pen-icons` directly otherwise).
- **Taskflow** (Section 2 and Task 1 only; Section 4 does the real sync): back up `packages/ui/src/components/pen-icons/sources.generated.ts`, `BEARINGKIND_ROOT= bun scripts/sync-pen-icons.ts --from <bk checkout>`, hash the file, restore the backup by copy, check `git status` shows it as before.

Outputs = every path `git status --porcelain` lists after the recipe (plus Taskflow's generated file), each with its sha256.

## Task 1: push `main/`

- [ ] Remove the Section 2 worktrees (`git worktree remove --force` on the paths recorded in `handoff.md`) and stop the preview server (`devserver remove`).
- [ ] In `main/`: `git pull --ff-only` is impossible with local commits; use `git fetch origin && git rebase origin/main`, rerun `fit-references.ts --check`, `fit.ts --check`, `export.ts --check`, pen-icons `generate:check` and the Global Constraints checks.
- [ ] Before pushing: compare the rebased HEAD's input hashes (and Taskflow's sync inputs at its HEAD) with `reviews/gate2-outputs.json`. Any relevant input changed: don't push; stop and notify the owner (recapture needed, back to gate 2). Otherwise run the recipe for every consumer with recorded outputs (BST, Rookshade, Journal, Taskflow) in a fresh `git worktree add --detach <scratch>/bk-replay HEAD` (`bun install --frozen-lockfile`; covered by the gate-1 approval; never committed) and compare the **full** changed-path set and every sha256. Any mismatch not explained by a recorded input change: don't push; back to gate 2 with the diff. Then `git worktree remove --force <scratch>/bk-replay` and push (on a rejected push, repeat this task from the rebase).

## Task 2: adopt, one clone at a time

For each of `baby-sleep/` (BST), `rookshade/`, `journal/` that the change list names:

- [ ] `git pull --ff-only` in that clone (it now has the fitted masters and pen-icons modules). Check `git status` first: other agents may have work in progress there; touch only the icon files, and format with `bun fmt <our paths>` unless the tree is otherwise clean (Global Constraints).
- [ ] Run the adoption recipe for this consumer.
- [ ] That app's test workspace (`bun run test -- --workspace <path>`, incl. `apps/rookshade/src/pen-icons.test.ts`), typecheck, lint on changed files.
- [ ] Compare against `reviews/gate2-outputs.json`: every changed path and its sha256 match this consumer's record, and no other path changed. A mismatch whose cause is an upstream change to the app's generator or icon inputs since gate 2 (compare the recorded input hashes): stop, don't commit, notify the owner (recapture needed). Any other mismatch: investigate before committing. Consumers the owner chose to adopt unpreviewed (gate 2): record their output hashes in `reviews/gate2-outputs.json` instead.
- [ ] Commit `chore(icons): adopt fitted Pen icons` (no trailers), push (rebase on rejection).

## Task 3: record

- [ ] `handoff.md`: commits per clone. Docs in product folders (`docs/baby-sleep-tracker`, `docs/journal`) are not updated unless they quote icon sizes (grep; if they do, update in that clone's commit).
