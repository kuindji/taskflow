# Section 1: fit rule, table, guard, masters (BearingKind `main/`)

Repo: `~/Projects/BearingKind/main`. `S = assets/baby-sleep-tracker/icons/source`. Read the index's **Global Constraints**, **Fit rule** and **Cross-section interfaces** first. Record the base commit (`git rev-parse HEAD` after `git pull --ff-only`) in `handoff.md`.

Ends with: one or more local commits (not pushed), preview served, change list written; **owner gate 1**.

## Task 1: references

**Files:** `S/taskflow-uses.ts` (new: `LUCIDE` moved out of `taskflow-preview.ts`, which imports it; no side effects), `S/fit-references.ts` (writer), `S/fit-references.json`; both `.ts` into `S/tsconfig.json`.

- [ ] `referenceNames(icon, folder)` per the Fit rule, returning uses `{ name | logo, filled }`. Tests: `"lucide:Pin (pinned, fill-current)"` → `Pin` filled; `"lucide:Pin (not pinned)"` → `Pin` outline; `"lucide:Circle (filled)"` (Journal `record`) → `Circle` filled; `"lucide:CircleIcon (radio, fill-current)"` → `Circle` filled; `"sf:book, lucide:BookOpen"` → `Book`, `BookOpen`; `"lucide:Terminal, lucide:SquareTerminal"`; `"none"` → none; `agent-claude` (`ClaudeIcon`) → logo `agent-claude`; a `FIT_EXEMPT` id → none whatever its `current`; `edit` gains Taskflow's `Pencil`; `help` gains `CircleHelp`. `referenceSvg(use, ink)`: `Plus` gives ink (stroke attrs present); the ink argument reaches stroke and fill; `Pin` outline vs filled differ; `Circle` resolves to the baseline's `CircleIcon`; `agent-opencode` (240×300) lands inside the 24×24 viewport; `taskflow-preview.ts` still renders every `LUCIDE` name.
- [ ] `STAND_INS` (owner may strike any at gate 1; a strike adds a `FIT_EXEMPT` entry for each drawing that used it; the row stays, so the writer never throws on a struck token):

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
- [ ] Writer per the index (baseline by name, then `BASELINE_ALIASES`, else `lucide-react-native` `.mjs` node arrays; baseline `logos` for the agent logos; throw on a missing name). `--check` exits 1 when stale.

## Task 2: fit, table, guard

**Files:** `S/fit.ts`, `S/fit.generated.json`, `packages/pen-icons/src/fit.test.ts` (guard; check how `export.test.ts` there imports from `S/` and do the same).

- [ ] TDD the pure parts: threshold (0.949 fits, 0.95 doesn't), never shrink, translate = the minimum shift into `[0.75, 23.25]` rounded up to 0.01 (both-sides overflow = doesn't fit), a candidate is quantised before it is measured (the stored entry replayed through `applyFit` measures what the search accepted), the ascending scan returns the first fitting candidate with `ratio >= 1.0`, a full-bleed reference ends `boundsLimited` at the first fitting candidate descending from `S_hi` (a stub measurer with a non-monotonic size, where a larger scale fits after a smaller one doesn't, picks the larger), `S_hi` fitting expands it ×1.5 and rescans (a stub where only a scale above the first `S_hi` reaches ratio 1.0 finds it), the cap of 8 fitting throws, measurement runs on `iconBody(applyFit(...), id)`, `applyFit` keeps every line `w` and the pen untouched (`mapArt(..., wk = 1)`; dots scale with geometry), replay of a stored entry gives byte-identical SVG.
- [ ] `inkBox` per the Fit rule's pinned pipeline (336 px wrapper SVG, density 72, raw alpha > 64, units from `28 / info.width`). Record `sharp.versions` (sharp + libvips) in the table.
- [ ] `fit.ts --write`: every drawing in `export.ts`'s folder registry (export it from `export.ts` or a shared module; one registry): referenced → measure, iterate, store entry; unreferenced → must be in `FIT_EXEMPT`, else throw. `--check`: recompute, exit 1 on any difference.
- [ ] Guard test per the Fit rule (exactly one of table / exemption; every bounds-limited entry, whatever its ratio, re-proved by the shared `fitTransform` search: it fits and no candidate in `(scale, S_hi]` does; one search pass per drawing serves both the staleness check and this proof). Time the guard and set an explicit per-test timeout (≥ 3× measured; Bun's default is 5 s). Seed `FIT_EXEMPT` from the `--write` failures, one reason each; list them in `handoff.md` for the owner.

## Task 3: masters + `packages/pen-icons`

- [ ] `export.ts` replays entries with `scale != 1`; `export.ts --check` also fails (with a pointer to `fit.ts --write`) when the table is stale or a drawing has neither entry nor exemption.
- [ ] `bun S/fit-references.ts && bun S/fit.ts --write && bun S/export.ts`. Proof of scope: `git diff --name-only <base> -- ':(glob)assets/baby-sleep-tracker/icons/**/*.svg'` = exactly the SVGs of `scale != 1` entries; `export.ts --check` clean; `fit-references.ts --check` and `fit.ts --check` clean.
- [ ] `bun run --cwd packages/pen-icons generate`, then `generate:check`. ui-showcase `src/components/icon-set/pen-sources.ts` is a hand copy (`// Copied from assets/baby-sleep-tracker/icons/. Recopy when a drawing changes.`; `chevron`, `check`, `close`, `undo`): for each of those ids that changed, recopy the master verbatim with a small script (read master, `JSON.stringify`-safe literal), then format the file and check each value equals its master's bytes.
- [ ] Do **not** touch `apps/baby-sleep-tracker`, `apps/rookshade`, `packages/journal-app` (Section 3).

## Task 4: README rule

- [ ] `assets/baby-sleep-tracker/icons/README.md`: replace the interim Size note (BK 013d7014a) with the rule: references from `current` (+ `STAND_INS`, Taskflow's reuse map), `FIT_EXEMPT`, `fit.ts --write` → `fit.generated.json` → `export.ts`, the guard in `packages/pen-icons`. Say plainly: **a new set (TaskTray next) gives every drawing a `current` that names the icon it replaces (or a `FIT_EXEMPT` reason) and runs `fit.ts --write` before `export.ts`**; geometry scales, pen weight doesn't. Point to it from the Taskflow and Journal sections. Add a line to `assets/README.md` if it describes the export flow.

## Task 5: preview, change list, gate

- [ ] `S/fit-preview.ts` → `S/fit-preview.html` per the index (reference column from `referenceSvg(use, ink)` per theme; Pen cells with `currentColor` replaced by the theme's ink; check the dark half shows light ink; before = SVG at `<base>` via `git show`; follow `taskflow-preview.html`'s ignore/commit convention).
- [ ] `docs/design/pen-icon-fit-changes.md` per the index: for each consumer, `grep` usages of each changed id; BST/Rookshade copies are compared by id (`apps/*/src/assets/icons/<id>.svg` present?) and each copy's master path is recorded (Section 3's adoption recipe copies from it; a copy whose bytes match no master is listed for the owner, not guessed), BST tab/watch PNG lists read from its generator. Mark which places Section 2 will capture and which it can't (with why).
- [ ] Checks (Global Constraints), commit: `feat(icons): fit Pen drawings to the icons they replace` (sources, table, masters, pen-icons modules, guard) and `docs(icons): Pen icon size rule` (README, change list). Don't push.
- [ ] Serve the preview, look at it yourself (no clipping, nothing pushed off-centre, fitted ones no longer read small).
- [ ] **Owner gate 1**: stop; `handoff.md` gets the preview URL, change-list path, count of changed ids per consumer, the `FIT_EXEMPT` list, the stand-ins and the `boundsLimited` ids (agent logos at least). Questions: approve the fitted set; strike stand-ins/ids; confirm exemptions; **allow Section 2 to write BST/Rookshade/Journal paths in throwaway scratch worktrees of `main/` (never committed) to simulate adoption for captures** — `AGENTS.md` gives a worktree its clone's ownership, and the unpushed candidate exists only in `main/`, so without this the product captures can't happen before push (fallback if refused: capture only `main/`-owned consumers — website, ui-showcase, Taskflow, pen-icons dev screens — and list the product apps as not captured; their adoption then waits for an owner-picked route at gate 2, see Section 2; the adoption recipe itself is fixed in Section 3 either way).
