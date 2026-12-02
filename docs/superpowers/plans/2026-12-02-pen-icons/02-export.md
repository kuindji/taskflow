# Section 2: Picks, export and README (BearingKind)

Repo: `~/Projects/BearingKind/main`. `S = assets/baby-sleep-tracker/icons/source`.
Read first: `handoff.md` "Owner picks" (from the Section 1 gate), `S/export.ts`, `packages/pen-icons/src/export.test.ts`, `packages/pen-icons/scripts/options.ts`.

Redraws the owner asked for are done first, shown on the candidates page, and confirmed by the owner before Task 1 (stop the chain and notify if a redraw is pending).

### Task 1: Picks into TASKFLOW_GROUPS, LIGHT_PEN fixed

**Files:**
- Modify: `S/taskflow-art.ts`, `S/render.ts`, `S/light-pens.ts` (delete it, and its `tsconfig.json` entry, if nothing else needs the variants; the preview then shows only `LIGHT_PEN`), `S/taskflow-preview.ts` (renders `TASKFLOW_GROUPS` now that `TASKFLOW_CANDIDATES` is empty)

**Interfaces:**
- Produces: `TASKFLOW_GROUPS` (picked drawings under their final ids, `name`/`use`/`current` filled), `TASKFLOW_CANDIDATES = []`, `TASKFLOW_LIGHT_IDS` (every id in the plan index table, folder per the table and the owner's keep/redraw picks), `LIGHT_PEN` in `render.ts` = the picked variant's values (`lineScale` included) with `name: "light"`.

- [ ] **Step 1:** Move the picked variants under their final ids; delete the rest. Update the plan index table in Taskflow for any id the owner changed.
- [ ] **Step 2:** `bun run typecheck:assets`. Expected: PASS.
- [ ] **Step 3: Commit** `feat(pen-icons): Taskflow drawings and light pen (owner picks)`.

### Task 2: Export taskflow/ and light/

**Files:**
- Modify: `S/export.ts`, `packages/pen-icons/src/export.test.ts`

- [ ] **Step 1: Update the tests** in `export.test.ts`: the written count becomes `83 + TASKFLOW_GROUPS icons + TASKFLOW_LIGHT_IDS.length` (assert against those expressions, not a literal); `checkIconExport(emptyRoot)` contains `taskflow/<first TASKFLOW_GROUPS icon id>.svg (missing)` and `light/<first TASKFLOW_LIGHT_IDS id>.svg (missing)` (ids taken from the arrays, not literals, so the owner's picks can't break the test); a stale `light/renamed.svg` is reported `(no drawing)` and removed by `writeIconExport`; after `writeIconExport(root)`: for the first `TASKFLOW_LIGHT_IDS` entry whose regular file has no `id=` (a line-only drawing such as `chevron`; assert one exists), its light file differs from the regular one (only its stroke widths change). No test names a Pen id literally: the owner may replace any reused drawing; for the first `TASKFLOW_LIGHT_IDS` entry whose regular file contains `<mask` (a mask survives every light pen, hatching may not; assert one exists), its light file has a non-empty set of `id="…"`, every one starting `bst-<id>-light-`, and every `url(#…)` points at one of them; a `TASKFLOW_LIGHT_IDS`-style entry whose id is not in its folder makes the light resolver throw (export the resolver, e.g. `lightDrawFor(entry)`, only if the test needs it).
- [ ] **Step 2: Run** `bun run test -- --workspace packages/pen-icons`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement** in `export.ts`: `["taskflow", TASKFLOW_GROUPS]` in `FOLDERS`; a light folder whose files are `light/<id>.svg` = `iconFile`-style wrapper around `iconBody(draw, id, LIGHT_PEN)` for each `TASKFLOW_LIGHT_IDS` entry (resolve `draw` from the entry's folder's groups; throw if an id is not found). Extend `iconFile` with an optional `pen` parameter rather than duplicating the wrapper.
- [ ] **Step 4: Run** `bun assets/baby-sleep-tracker/icons/source/export.ts`, then `bun run test -- --workspace packages/pen-icons` and `--check`. Expected: PASS; the only new files are under `taskflow/` and `light/`; `git status` shows no change to existing SVGs.
- [ ] **Step 5: Commit** `feat(pen-icons): export Taskflow drawings and light renders`.

### Task 3: pen-icons package and README

**Files:**
- Modify: `packages/pen-icons/scripts/options.ts` (add the `taskflow/` root; not `light/`, whose names repeat other folders'), regenerated `packages/pen-icons/src/icons/*.generated.ts`
- Modify: `assets/baby-sleep-tracker/icons/README.md`, `S/preview.ts` only if its header comment or Journal section needs a pointer to `taskflow-preview.ts`

- [ ] **Step 1:** Add the root, run `bun run generate` in `packages/pen-icons`, then `bun run test -- --workspace packages/pen-icons`. Expected: PASS.
- [ ] **Step 2:** README: file count line, a "Taskflow" section with a table (file, where Taskflow shows it, replaces) like Journal's, a "Light renders" paragraph (`light/`, `LIGHT_PEN`, 8–14 px, uid suffix `-light`, `TASKFLOW_LIGHT_IDS`), and the `export.ts` description updated.
- [ ] **Step 3:** Global checks (plan index), including the root `bun run typecheck` and `bun run lint` required for `packages/` changes. **Commit** `feat(pen-icons): Taskflow set in pen-icons and README`, then `git pull --rebase && git push`. Record the pushed commit in `handoff.md`.
