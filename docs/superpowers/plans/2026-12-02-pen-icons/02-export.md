# Section 2: Picks, export and README (BearingKind)

Repo: `~/Projects/BearingKind/main`. `S = assets/baby-sleep-tracker/icons/source`.
Read first: `handoff.md` "Owner picks" (from the Section 1 gate), `S/export.ts`, `packages/pen-icons/src/export.test.ts`, `packages/pen-icons/scripts/options.ts`.

No redraws are pending: the owner kept every reused id as is (`handoff.md`, 2026-12-02). Every icon uses the regular pen (`ICON_PEN`) at every size; there is no `LIGHT_PEN` and no `light/` export (spec, Amendments, "Regular pen only").

### Task 1: Picks into TASKFLOW_GROUPS

**Files:**
- Modify: `S/taskflow-art.ts` (picks in, `TASKFLOW_LIGHT_IDS` deleted), `S/taskflow-preview.ts` (renders `TASKFLOW_GROUPS` now that `TASKFLOW_CANDIDATES` is empty)
- Unchanged: `S/render.ts` (no `LIGHT_PEN`), `S/light-pens.ts` and its `tsconfig.json` entry (Section 1's `Pen.name`/`lineScale`/skip guards and `LIGHT_PEN_VARIANTS` stay, tested and unused by exports)

**Interfaces:**
- Produces: `TASKFLOW_GROUPS` (picked drawings under their final ids, `name`/`use`/`current` filled), `TASKFLOW_CANDIDATES = []`. No `TASKFLOW_LIGHT_IDS`, no `LIGHT_PEN`.

- [ ] **Step 1:** Move the picked variants (`handoff.md` "Owner picks") under their final ids (the `-a/-b/-c` suffix dropped); delete the rest. `zap-a` is BST's `event`, so there is no `taskflow/zap`: Lucide `Zap` maps to top-level `event` (plan index table). Delete `TASKFLOW_LIGHT_IDS`.
- [ ] **Step 2:** `bun run typecheck:assets`. Expected: PASS.
- [ ] **Step 3: Commit** `feat(pen-icons): Taskflow drawings (owner picks)`.

### Task 2: Export taskflow/

**Files:**
- Modify: `S/export.ts`, `packages/pen-icons/src/export.test.ts`

- [ ] **Step 1: Update the tests** in `export.test.ts`: the written count becomes `83 + TASKFLOW_GROUPS icons` (assert against that expression, not a literal); `checkIconExport(emptyRoot)` contains `taskflow/<first TASKFLOW_GROUPS icon id>.svg (missing)` (id taken from the array, not a literal); a stale `taskflow/renamed.svg` is reported `(no drawing)` and removed by `writeIconExport`.
- [ ] **Step 2: Run** `bun run test -- --workspace packages/pen-icons`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement** in `export.ts`: `["taskflow", TASKFLOW_GROUPS]` in `FOLDERS`.
- [ ] **Step 4: Run** `bun assets/baby-sleep-tracker/icons/source/export.ts`, then `bun run test -- --workspace packages/pen-icons` and `--check`. Expected: PASS; the only new files are under `taskflow/`; `git status` shows no change to existing SVGs.
- [ ] **Step 5: Commit** `feat(pen-icons): export Taskflow drawings`.

### Task 3: pen-icons package and README

**Files:**
- Modify: `packages/pen-icons/scripts/options.ts` (add the `taskflow/` root), regenerated `packages/pen-icons/src/icons/*.generated.ts`
- Modify: `assets/baby-sleep-tracker/icons/README.md`, `S/preview.ts` only if its header comment or Journal section needs a pointer to `taskflow-preview.ts`

- [ ] **Step 1:** Add the root, run `bun run generate` in `packages/pen-icons`, then `bun run test -- --workspace packages/pen-icons`. Expected: PASS.
- [ ] **Step 2:** README: file count line, a "Taskflow" section with a table (file, where Taskflow shows it, replaces) like Journal's, and the `export.ts` description updated. No "Light renders" paragraph: Taskflow draws the regular pen at every size, 8 px included.
- [ ] **Step 3:** Global checks (plan index), including the root `bun run typecheck` and `bun run lint` required for `packages/` changes. **Commit** `feat(pen-icons): Taskflow set in pen-icons and README`, then `git pull --rebase && git push`. Record the pushed commit in `handoff.md`.
