# Section 1: fit rule, table, guard, masters (BearingKind `main/`)

Repo: `~/Projects/BearingKind/main`. `S = assets/baby-sleep-tracker/icons/source`. Read the index's **Global Constraints**, **Fit rule** and **Cross-section interfaces** first. Record the base commit (`git rev-parse HEAD` after `git pull --ff-only`) in `handoff.md`.

Ends with: one or more local commits (not pushed), preview served, change list written; **owner gate 1**.

## Task 1: references

**Files:** `S/taskflow-uses.ts` (new: `LUCIDE` moved out of `taskflow-preview.ts`, which imports it; no side effects), `S/fit-references.ts` (writer), `S/fit-references.json`; both `.ts` into `S/tsconfig.json`.

- [ ] `referenceNames(icon, folder)` per the Fit rule. Tests: `"lucide:Pin (pinned, fill-current)"` → `Pin` filled; `"sf:book, lucide:BookOpen"` → `Book`, `BookOpen`; `"lucide:Terminal, lucide:SquareTerminal"`; `"none"` → none; `edit` gains Taskflow's `Pencil`.
- [ ] `STAND_INS` (owner may strike any at gate 1; struck ones go to `FIT_EXEMPT`):

| `current` | Lucide stand-in |
|---|---|
| `sf:sun.max` | `Sun` |
| `sf:chart.line.uptrend.xyaxis` | `ChartLine` |
| `sf:gearshape` | `Settings` |
| `sf:book` | `Book` |
| `sf:photo.on.rectangle` | `Images` |
| `sf:ellipsis.circle` | `CircleEllipsis` |
| `mdi:sleep` | `BedDouble` |
| `mdi:weather-night` | `Moon` |
| `mdi:notebook-outline` | `Notebook` |
| `mdi:chevron-double-right` | `ChevronsRight` |
| `mdi:arrow-right` | `ArrowRight` |
| `mdi:star`, `mdi:star-outline` | `Star` (`mdi:star` filled) |
| `mdi:gesture-swipe-horizontal` | `MoveHorizontal` |
| `mdi:account-star`, `mdi:account-edit`, `mdi:account-eye` | `User` |

  Any other `sf:`/`mdi:` value: the writer throws; add a row and record it under Deviations in `handoff.md`.
- [ ] Writer per the index (baseline first, else `lucide-react-native` `.mjs` node arrays; throw on a missing name). `--check` exits 1 when stale.

## Task 2: fit, table, guard

**Files:** `S/fit.ts`, `S/fit.generated.json`, `packages/pen-icons/src/fit.test.ts` (guard; check how `export.test.ts` there imports from `S/` and do the same).

- [ ] TDD the pure parts: threshold (0.949 fits, 0.95 doesn't), never shrink, translate clamps into `[0.75, 23.25]`, `applyFit` keeps every line `w` and the pen untouched (`mapArt(..., wk = 1)`; dots scale with geometry), replay of a stored entry gives byte-identical SVG.
- [ ] `inkBox` per the Fit rule (sharp, padded 288 px canvas, `currentColor` → black). Record `sharp` version in the table.
- [ ] `fit.ts --write`: every drawing in `export.ts`'s folder registry (export it from `export.ts` or a shared module; one registry): referenced → measure, iterate, store entry; unreferenced → must be in `FIT_EXEMPT`, else throw. `--check`: recompute, exit 1 on any difference.
- [ ] Guard test per the Fit rule. Seed `FIT_EXEMPT` from the `--write` failures, one reason each; list them in `handoff.md` for the owner.

## Task 3: masters + `packages/pen-icons`

- [ ] `export.ts` replays entries with `scale != 1`; `export.ts --check` also fails (with a pointer to `fit.ts --write`) when the table is stale or a drawing has neither entry nor exemption.
- [ ] `bun S/fit-references.ts && bun S/fit.ts --write && bun S/export.ts`. Proof of scope: `git diff --name-only <base> -- assets/baby-sleep-tracker/icons` = exactly the SVGs of `scale != 1` entries (+ the new source files); `export.ts --check` clean.
- [ ] `bun run --cwd packages/pen-icons generate`, then `generate:check`. ui-showcase `src/components/icon-set/pen-sources.ts`: find how it's produced; regenerate if it copies sources.
- [ ] Do **not** touch `apps/baby-sleep-tracker`, `apps/rookshade`, `packages/journal-app` (Section 3).

## Task 4: README rule

- [ ] `assets/baby-sleep-tracker/icons/README.md`: replace the interim Size note (BK 013d7014a) with the rule: references from `current` (+ `STAND_INS`, Taskflow's reuse map), `FIT_EXEMPT`, `fit.ts --write` → `fit.generated.json` → `export.ts`, the guard in `packages/pen-icons`. Say plainly: **a new set (TaskTray next) gives every drawing a `current` that names the icon it replaces (or a `FIT_EXEMPT` reason) and runs `fit.ts --write` before `export.ts`**; geometry scales, pen weight doesn't. Point to it from the Taskflow and Journal sections. Add a line to `assets/README.md` if it describes the export flow.

## Task 5: preview, change list, gate

- [ ] `S/fit-preview.ts` → `S/fit-preview.html` per the index (before = SVG at `<base>` via `git show`; follow `taskflow-preview.html`'s ignore/commit convention).
- [ ] `docs/design/pen-icon-fit-changes.md` per the index: for each consumer, `grep` usages of each changed id; BST/Rookshade copies are compared by id (`apps/*/src/assets/icons/<id>.svg` present?), BST tab/watch PNG lists read from its generator. Mark which places Section 2 will capture and which it can't (with why).
- [ ] Checks (Global Constraints), commit: `feat(icons): fit Pen drawings to the icons they replace` (sources, table, masters, pen-icons modules, guard) and `docs(icons): Pen icon size rule` (README, change list). Don't push.
- [ ] Serve the preview, look at it yourself (no clipping, nothing pushed off-centre, fitted ones no longer read small).
- [ ] **Owner gate 1**: stop; `handoff.md` gets the preview URL, change-list path, count of changed ids per consumer, the `FIT_EXEMPT` list and the stand-ins. Questions: approve the fitted set; strike stand-ins/ids; confirm exemptions.
