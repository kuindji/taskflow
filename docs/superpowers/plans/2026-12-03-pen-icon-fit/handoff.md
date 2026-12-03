# Handoff: Pen icon fit

Keep this file short. It is the only state carried between sessions. No narrative.

Plan: `../2026-12-03-pen-icon-fit.md`. Chain: `chain.md`. BearingKind clone: `~/Projects/BearingKind/main`. Predecessor: TSK-7 (`../2026-12-02-pen-icons/`).

## Next step

**Chain finished; owner notified.** Owner: review and push Taskflow (317b554f and the docs commits). `~/.cache/pen-icon-fit/` and sim `DA0DBE93…` deleted 2026-12-03 at the owner's request (captures no longer exist).

## Status

| # | Step | Status | Commits |
|---|---|---|---|
| – | Plan reviews | round 1 done (3B 6M 3m, all folded); round 2 done (1B 6M 3m, all folded); round 3 done (1B 3M 3m, all folded, cap reached); round 4 done (1B 2M 5m, all folded); round 5 done (1B graded minor, 4M confirmed + 1 rejected, 2m; folded) — no blocker, reviews closed | |
| 1 | Fit rule, table, guard, masters (gate 1) | done, review 1 round (0B 2M 3m, all confirmed and fixed), at gate 1 | BK `main/` (pushed in Section 3): 4e5500cb3, 6d0135e56, ac3fccec6 |
| 2 | Captures (gate 2) | done, at gate 2 (`gate2.md`, `reviews/gate2-outputs.json`) | Taskflow only (docs) |
| 3 | Push main/, adopt in product clones | done: replay matched gate 2 (44 paths + Taskflow sha); every clone's outputs matched its record | BK pushed: `main/` 690ec95da..ac3fccec6; rookshade c090a4202, journal 4c7c2c1d5, baby-sleep 562e1a694 |
| 4 | Taskflow re-sync | done: 42 ids = change list, sha256 = gate-2 record, `--check` clean, 3 pen-icons test files + `packages/ui` typecheck/lint pass; review 1 round, no findings | Taskflow 317b554f (unpushed) |

## Owner picks

- 2026-12-03: after round 3 hit the cap, keep reviewing (round 4, 5, …) until a round has no confirmed blocker; then fold what it found and go to Section 1.
- 2026-12-03: size to fit (per-icon, not a global viewBox change). Fix at the source in BearingKind so every app gets it; changed places in other apps are previewed with their capture tooling and listed per app before push.
- 2026-12-03: the rule must be written down and enforced in scripts, because TaskTray is about to switch to Pen icons.
- 2026-12-03, gate 1: "All icons are ok, approved. What I need to see is how they look in existing UI." Read as: fitted set approved; no stand-in or id struck; the 16 `FIT_EXEMPT` entries stand; Section 2 may write BST/Rookshade/Journal paths in throwaway scratch worktrees of `main/` under `~/.cache/pen-icon-fit/` (never committed), since that is the only way to show the product apps' existing UI before push. The owner's focus for gate 2: the icons in the real app screens.

- 2026-12-03, gate 2: "Everything looks better than before. :)" Read as: captured places approved for push. Follow-up answers the same day: every place not captured (ui-showcase `check`, BST share/toasts, Journal unreached states, Rookshade packages/ui places) → "adopt unpreviewed"; the red window between the `main/` push and the product adoptions is accepted. Every consumer still has recorded outputs in `reviews/gate2-outputs.json` (BST, Rookshade, Journal, Taskflow), so Section 3 compares against them as planned; ui-showcase has no recipe outputs (its copy is in `main/` already).

## Facts for the next step

- Section 4's expected sha256 for `packages/ui/src/components/pen-icons/sources.generated.ts` = `taskflow.outputs` in `reviews/gate2-outputs.json`; Section 3's replay reproduced it from `ac3fccec6` (Taskflow sync inputs unchanged since gate 2).
- Gate-2 worktrees removed, pages server stopped (Section 3). `W = ~/.cache/pen-icon-fit/` still holds captures, pages and scratch scripts (no worktrees); delete `W` when the owner no longer needs them.
- Simulator "BabySleep Visual Compact" `DA0DBE93-65D5-42DE-9145-79C50B516931` still exists (shut down); delete it when the owner no longer needs recaptures (`xcrun simctl delete DA0DBE93-…`).
- BK `main/` base: `013d7014a` (the interim README commit, pushed with Section 1; origin/main is its parent `690ec95da`, unchanged at `git fetch` 2026-12-03). The SVG masters at `013d7014a` equal origin's, so it serves as `bk-before`. Section 1 commits on top (pushed in Section 3): 4e5500cb3 (fit), 6d0135e56 (docs), ac3fccec6 (review fixes).
- Fit code: `S/fit.ts` (`referenceNames`, `referenceSvg`, `inkBox` in whole pixels of the 336 px canvas, `searchFit`, `fitTransform`, `computeFitTable`, `--write`/`--check`), `S/fit-references.ts` → `S/fit-references.json`, `S/folders.ts` (registry, keys `folder/id`), `S/taskflow-uses.ts` (`LUCIDE`, `LOGOS`, `REUSED`), `S/fit-preview.ts`. Guard: `packages/pen-icons/src/fit.test.ts` (~1.5 s, timeout 30 s); units: `fit-rule.test.ts`.
- On an owner strike: edit `STAND_INS`/`FIT_EXEMPT` in `S/fit.ts`, then `fit-references.ts`, `fit.ts --write`, `export.ts`, pen-icons `generate`, showcase recopy (only `check` is a changed copy today; script idea: import `PEN_SHOWCASE_SOURCES`, replace each single-quoted literal whose master differs), `fit-preview.ts`, change list.
- Change list was produced by a scratch collector (imports via `git grep "@mobile-apps/pen-icons/icons/<id>\""`, app copies compared byte-for-byte with masters at base, Taskflow call sites = `packages/ui` files containing `PenIcon` and `"<id>"`); every BST and Rookshade copy matched a master.
- Lucide reference markup: `S/taskflow-baseline.json` (lucide-react 0.577.0) first, else `node_modules/lucide-react-native` 1.27.0.
- Screenshot helper that worked: playwright-core at `~/.bun/install/global/node_modules/playwright-core/index.mjs`, `chromium.connectOverCDP(<endpoint from taskflow-cli browser open>)`.

## Deviations from the plan

- Section 2: BST capture sim recreated (above) and the scratch worktrees' `scripts/visual-review-gallery/driver.ts` pointed at it; gallery manifests therefore record `-dirty` commits. Reused Debug builds: Sleep Test from `baby-sleep/` (Nov 30), Journal Dev from DerivedData (Nov 29); Rookshade built from a scratch `expo prebuild` in `bk-before` (the `rookshade/` clone's iOS project lacks codegen outputs; not touched). The capture tool took `en` and `ru` per scenario; pages show `en`. No Android (AVD gone). Journal/Rookshade/Taskflow/website captures were not by gallery tooling: Maestro flows and Playwright; the website/showcase/Taskflow part ran in a forked agent. The adoption recipe ran exactly as written; `03-adopt.md` unchanged.

- Section 1: tests were written alongside the code rather than strictly first (review-fix tests were red first). `FIT_EXEMPT` and the table key drawings by `folder/id` (the SVG path), not bare id. The guard's bounds check is the plan's [0.5, 23.5] in whole pixels (30..306 px); no separate one-pixel slack. `export.ts --check` runs the full fit recompute (about 1.5 s) rather than a cheaper staleness hash. Logo references keep their own colours in the preview (Kimi's blue); measurement uses alpha only.

- Section 3: recipe run per clone (only that consumer's steps, not the scratch `recipe.sh`, which writes all three apps). Root `bun run typecheck` fails in `rookshade/` (stale node_modules: unpatched RN Skia in `journal-app`, stale expo-router route types in BST) and in `journal/` (stale BST route types), none in icon paths; each clone's own app typechecks (`rookshade`, `journal-app`, BST in `baby-sleep/`: root typecheck + lint exit 0). `bun install` not run in those clones (shared with other agents). Lint in `rookshade/` fails on the same Skia file. No product doc quotes drawing extents; none updated.
