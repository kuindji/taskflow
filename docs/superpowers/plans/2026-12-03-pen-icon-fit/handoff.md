# Handoff: Pen icon fit

Keep this file short. It is the only state carried between sessions. No narrative.

Plan: `../2026-12-03-pen-icon-fit.md`. Chain: `chain.md`. BearingKind clone: `~/Projects/BearingKind/main`. Predecessor: TSK-7 (`../2026-12-02-pen-icons/`).

## Next step

**Implement Section 3** (`03-adopt.md`): gate 2 answered (Owner picks). Task 1 starts by removing the gate-2 worktrees and stopping the pages server (Facts).

## Status

| # | Step | Status | Commits |
|---|---|---|---|
| – | Plan reviews | round 1 done (3B 6M 3m, all folded); round 2 done (1B 6M 3m, all folded); round 3 done (1B 3M 3m, all folded, cap reached); round 4 done (1B 2M 5m, all folded); round 5 done (1B graded minor, 4M confirmed + 1 rejected, 2m; folded) — no blocker, reviews closed | |
| 1 | Fit rule, table, guard, masters (gate 1) | done, review 1 round (0B 2M 3m, all confirmed and fixed), at gate 1 | BK `main/` (unpushed): 4e5500cb3, 6d0135e56, ac3fccec6 |
| 2 | Captures (gate 2) | done, at gate 2 (`gate2.md`, `reviews/gate2-outputs.json`) | Taskflow only (docs) |
| 3 | Push main/, adopt in product clones | | |
| 4 | Taskflow re-sync | | |

## Owner picks

- 2026-12-03: after round 3 hit the cap, keep reviewing (round 4, 5, …) until a round has no confirmed blocker; then fold what it found and go to Section 1.
- 2026-12-03: size to fit (per-icon, not a global viewBox change). Fix at the source in BearingKind so every app gets it; changed places in other apps are previewed with their capture tooling and listed per app before push.
- 2026-12-03: the rule must be written down and enforced in scripts, because TaskTray is about to switch to Pen icons.
- 2026-12-03, gate 1: "All icons are ok, approved. What I need to see is how they look in existing UI." Read as: fitted set approved; no stand-in or id struck; the 16 `FIT_EXEMPT` entries stand; Section 2 may write BST/Rookshade/Journal paths in throwaway scratch worktrees of `main/` under `~/.cache/pen-icon-fit/` (never committed), since that is the only way to show the product apps' existing UI before push. The owner's focus for gate 2: the icons in the real app screens.

- 2026-12-03, gate 2: "Everything looks better than before. :)" Read as: captured places approved for push. Follow-up answers the same day: every place not captured (ui-showcase `check`, BST share/toasts, Journal unreached states, Rookshade packages/ui places) → "adopt unpreviewed"; the red window between the `main/` push and the product adoptions is accepted. Every consumer still has recorded outputs in `reviews/gate2-outputs.json` (BST, Rookshade, Journal, Taskflow), so Section 3 compares against them as planned; ui-showcase has no recipe outputs (its copy is in `main/` already).

## Facts for the next step

- Gate 2 leftovers to clean in Section 3 Task 1: worktrees `~/.cache/pen-icon-fit/bk-after` (recipe applied; `driver.ts` compact id patched) and `~/.cache/pen-icon-fit/bk-before` (driver patched; untracked `apps/rookshade/ios` from a scratch prebuild) → `git -C ~/Projects/BearingKind/main worktree remove --force <path>`. Pages server: pid 10529, `python3 -m http.server 8765 --bind 127.0.0.1 --directory ~/.cache/pen-icon-fit/pages`, devserver-registered; `kill` + `taskflow-cli devserver remove --pid 10529`. Scratch also in `W`: `tf-sandbox/`, `scripts/` (recipe.sh, build-pages.ts, gate2-outputs.ts), captures.
- Simulator "BabySleep Visual Compact" `DA0DBE93-65D5-42DE-9145-79C50B516931` (iPhone SE 3rd gen, iOS 27) created this session because the README's `6AE15B17…` no longer exists; shut down; has Sleep Test, Journal Dev, Rookshade Debug and 3 sample media. Delete it when the owner no longer needs recaptures (`xcrun simctl delete DA0DBE93-…`).
- Capture replay: BST `bun run --cwd apps/baby-sleep-tracker visual-review:capture --config ios-compact --root W/bst-<rev> --only <list in W/scripts/build-pages.ts>` (Metro 8081 from the worktree, `EXPO_PUBLIC_VISUAL_REVIEW=1`); Journal `W/jflows/capture.yaml`, Rookshade `W/rflows/capture.yaml` (Maestro, `-e OUT=<dir>`; Journal Metro `JOURNAL_VARIANT=dev` on 8086 + dev-client deep link, Rookshade Metro on 8081).

- BK `main/` base: `013d7014a` (the interim README commit, unpushed; origin/main is its parent `690ec95da`, unchanged at `git fetch` 2026-12-03). The SVG masters at `013d7014a` equal origin's, so it serves as `bk-before`. Section 1 commits on top, unpushed: 4e5500cb3 (fit), 6d0135e56 (docs), ac3fccec6 (review fixes).
- Fit code: `S/fit.ts` (`referenceNames`, `referenceSvg`, `inkBox` in whole pixels of the 336 px canvas, `searchFit`, `fitTransform`, `computeFitTable`, `--write`/`--check`), `S/fit-references.ts` → `S/fit-references.json`, `S/folders.ts` (registry, keys `folder/id`), `S/taskflow-uses.ts` (`LUCIDE`, `LOGOS`, `REUSED`), `S/fit-preview.ts`. Guard: `packages/pen-icons/src/fit.test.ts` (~1.5 s, timeout 30 s); units: `fit-rule.test.ts`.
- On an owner strike: edit `STAND_INS`/`FIT_EXEMPT` in `S/fit.ts`, then `fit-references.ts`, `fit.ts --write`, `export.ts`, pen-icons `generate`, showcase recopy (only `check` is a changed copy today; script idea: import `PEN_SHOWCASE_SOURCES`, replace each single-quoted literal whose master differs), `fit-preview.ts`, change list.
- Change list was produced by a scratch collector (imports via `git grep "@mobile-apps/pen-icons/icons/<id>\""`, app copies compared byte-for-byte with masters at base, Taskflow call sites = `packages/ui` files containing `PenIcon` and `"<id>"`); every BST and Rookshade copy matched a master.
- Lucide reference markup: `S/taskflow-baseline.json` (lucide-react 0.577.0) first, else `node_modules/lucide-react-native` 1.27.0.
- Screenshot helper that worked: playwright-core at `~/.bun/install/global/node_modules/playwright-core/index.mjs`, `chromium.connectOverCDP(<endpoint from taskflow-cli browser open>)`.

## Deviations from the plan

- Section 2: BST capture sim recreated (above) and the scratch worktrees' `scripts/visual-review-gallery/driver.ts` pointed at it; gallery manifests therefore record `-dirty` commits. Reused Debug builds: Sleep Test from `baby-sleep/` (Nov 30), Journal Dev from DerivedData (Nov 29); Rookshade built from a scratch `expo prebuild` in `bk-before` (the `rookshade/` clone's iOS project lacks codegen outputs; not touched). The capture tool took `en` and `ru` per scenario; pages show `en`. No Android (AVD gone). Journal/Rookshade/Taskflow/website captures were not by gallery tooling: Maestro flows and Playwright; the website/showcase/Taskflow part ran in a forked agent. The adoption recipe ran exactly as written; `03-adopt.md` unchanged.

- Section 1: tests were written alongside the code rather than strictly first (review-fix tests were red first). `FIT_EXEMPT` and the table key drawings by `folder/id` (the SVG path), not bare id. The guard's bounds check is the plan's [0.5, 23.5] in whole pixels (30..306 px); no separate one-pixel slack. `export.ts --check` runs the full fit recompute (about 1.5 s) rather than a cheaper staleness hash. Logo references keep their own colours in the preview (Kimi's blue); measurement uses alpha only.
