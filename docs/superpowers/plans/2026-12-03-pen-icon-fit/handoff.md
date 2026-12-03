# Handoff: Pen icon fit

Keep this file short. It is the only state carried between sessions. No narrative.

Plan: `../2026-12-03-pen-icon-fit.md`. Chain: `chain.md`. BearingKind clone: `~/Projects/BearingKind/main`. Predecessor: TSK-7 (`../2026-12-02-pen-icons/`).

## Next step

**Implement Section 2** (`02-captures.md`): before/after captures of every place the change list names, ends at owner gate 2. Gate 1 is answered (Owner picks, 2026-12-03): set approved, no strikes, exemptions stand, product-app captures in scratch worktrees allowed. The gate-1 preview server was stopped; regenerate with `bun assets/baby-sleep-tracker/icons/source/fit-preview.ts --base 013d7014a` if needed.

## Status

| # | Step | Status | Commits |
|---|---|---|---|
| – | Plan reviews | round 1 done (3B 6M 3m, all folded); round 2 done (1B 6M 3m, all folded); round 3 done (1B 3M 3m, all folded, cap reached); round 4 done (1B 2M 5m, all folded); round 5 done (1B graded minor, 4M confirmed + 1 rejected, 2m; folded) — no blocker, reviews closed | |
| 1 | Fit rule, table, guard, masters (gate 1) | done, review 1 round (0B 2M 3m, all confirmed and fixed), at gate 1 | BK `main/` (unpushed): 4e5500cb3, 6d0135e56, ac3fccec6 |
| 2 | Captures (gate 2) | | |
| 3 | Push main/, adopt in product clones | | |
| 4 | Taskflow re-sync | | |

## Owner picks

- 2026-12-03: after round 3 hit the cap, keep reviewing (round 4, 5, …) until a round has no confirmed blocker; then fold what it found and go to Section 1.
- 2026-12-03: size to fit (per-icon, not a global viewBox change). Fix at the source in BearingKind so every app gets it; changed places in other apps are previewed with their capture tooling and listed per app before push.
- 2026-12-03: the rule must be written down and enforced in scripts, because TaskTray is about to switch to Pen icons.
- 2026-12-03, gate 1: "All icons are ok, approved. What I need to see is how they look in existing UI." Read as: fitted set approved; no stand-in or id struck; the 16 `FIT_EXEMPT` entries stand; Section 2 may write BST/Rookshade/Journal paths in throwaway scratch worktrees of `main/` under `~/.cache/pen-icon-fit/` (never committed), since that is the only way to show the product apps' existing UI before push. The owner's focus for gate 2: the icons in the real app screens.

## Facts for the next step

- BK `main/` base: `013d7014a` (the interim README commit, unpushed; origin/main is its parent `690ec95da`, unchanged at `git fetch` 2026-12-03). The SVG masters at `013d7014a` equal origin's, so it serves as `bk-before`. Section 1 commits on top, unpushed: 4e5500cb3 (fit), 6d0135e56 (docs), ac3fccec6 (review fixes).
- Fit code: `S/fit.ts` (`referenceNames`, `referenceSvg`, `inkBox` in whole pixels of the 336 px canvas, `searchFit`, `fitTransform`, `computeFitTable`, `--write`/`--check`), `S/fit-references.ts` → `S/fit-references.json`, `S/folders.ts` (registry, keys `folder/id`), `S/taskflow-uses.ts` (`LUCIDE`, `LOGOS`, `REUSED`), `S/fit-preview.ts`. Guard: `packages/pen-icons/src/fit.test.ts` (~1.5 s, timeout 30 s); units: `fit-rule.test.ts`.
- On an owner strike: edit `STAND_INS`/`FIT_EXEMPT` in `S/fit.ts`, then `fit-references.ts`, `fit.ts --write`, `export.ts`, pen-icons `generate`, showcase recopy (only `check` is a changed copy today; script idea: import `PEN_SHOWCASE_SOURCES`, replace each single-quoted literal whose master differs), `fit-preview.ts`, change list.
- Change list was produced by a scratch collector (imports via `git grep "@mobile-apps/pen-icons/icons/<id>\""`, app copies compared byte-for-byte with masters at base, Taskflow call sites = `packages/ui` files containing `PenIcon` and `"<id>"`); every BST and Rookshade copy matched a master.
- Lucide reference markup: `S/taskflow-baseline.json` (lucide-react 0.577.0) first, else `node_modules/lucide-react-native` 1.27.0.
- Screenshot helper that worked: playwright-core at `~/.bun/install/global/node_modules/playwright-core/index.mjs`, `chromium.connectOverCDP(<endpoint from taskflow-cli browser open>)`.

## Deviations from the plan

- Section 1: tests were written alongside the code rather than strictly first (review-fix tests were red first). `FIT_EXEMPT` and the table key drawings by `folder/id` (the SVG path), not bare id. The guard's bounds check is the plan's [0.5, 23.5] in whole pixels (30..306 px); no separate one-pixel slack. `export.ts --check` runs the full fit recompute (about 1.5 s) rather than a cheaper staleness hash. Logo references keep their own colours in the preview (Kimi's blue); measurement uses alpha only.
