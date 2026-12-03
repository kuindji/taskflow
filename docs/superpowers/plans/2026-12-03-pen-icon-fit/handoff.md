# Handoff: Pen icon fit

Keep this file short. It is the only state carried between sessions. No narrative.

Plan: `../2026-12-03-pen-icon-fit.md`. Chain: `chain.md`. BearingKind clone: `~/Projects/BearingKind/main`. Predecessor: TSK-7 (`../2026-12-02-pen-icons/`).

## Next step

**Stopped at owner gate 1** (end of Section 1). Waiting for the owner's answers below; record them under "Owner picks", then the next step is **Implement Section 2** (`02-captures.md`).

Gate 1 package:
- Preview: http://127.0.0.1:8765/fit-preview.html (python http.server pid 79802, `python3 -m http.server 8765 --bind 127.0.0.1 --directory ~/Projects/BearingKind/main/assets/baby-sleep-tracker/icons/source`, registered as devserver "Pen fit previews :8765"; regenerate with `bun assets/baby-sleep-tracker/icons/source/fit-preview.ts --base 013d7014a`). 71 drawings, reference / before / after at 16, 24, 48 px, light and dark.
- Change list: BK `main/` `docs/design/pen-icon-fit-changes.md`.
- Changed ids per consumer: 71 masters in all; Journal app 28 (+3 tab PNGs: journal, photos, more-circle); BST copies 14 (+3 tab PNGs: notes, calendar, trends; watch PNGs none); Rookshade copies 10 (incl. goal, exit); website slices 6 (BST: notes, calendar, trends, edit; Journal: more; Rookshade: help); ui-showcase 1 (`check`, recopied); `penUIIcons` 7 (calendar, check, more, success, error, info, time); Taskflow 42 of 74.
- `FIT_EXEMPT` (16): `link`, `qr` (replace no icon), and 14 `type-*` event marks (replace an emoji or nothing).
- Stand-ins (`STAND_INS`): sf:sun.max→Sun, sf:chart.line.uptrend.xyaxis→ChartLine, sf:gearshape→Settings, sf:book→Book, sf:photo.on.rectangle→Images, sf:ellipsis.circle→CircleEllipsis, mdi:sleep→BedDouble, mdi:weather-night→Moon, mdi:notebook-outline→Notebook, mdi:chevron-double-right→ChevronsRight, mdi:arrow-right→ArrowRight, mdi:star→Star (filled), mdi:star-outline→Star, mdi:gesture-swipe-horizontal→MoveHorizontal, mdi:account-star/-edit/-eye→User.
- Bounds-limited: `taskflow/agent-codex` (0.84 → 0.938), `taskflow/agent-opencode` (0.878 → 0.938), `taskflow/agent-kimi` (0.913 → 0.978). `agent-claude` and `agent-pi` already pass.
- Worth a look: `taskflow/dot` scales ×2.491 (0.40 → 1.0): it now matches Lucide's filled `CircleIcon`, a much bigger radio dot; `edit` ×1.432; `journal/play` ×1.395.

Questions for the owner:
1. Approve the fitted set?
2. Strike any stand-ins or ids (each becomes a per-drawing `FIT_EXEMPT` entry)?
3. Confirm the 16 exemptions?
4. Allow Section 2 to write BST/Rookshade/Journal paths in throwaway scratch worktrees of `main/` under `~/.cache/pen-icon-fit/` (never committed) to simulate adoption for captures? If refused: capture only `main/`-owned consumers (website, ui-showcase, Taskflow, pen-icons dev screens); product apps get a route at gate 2.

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

## Facts for the next step

- BK `main/` base: `013d7014a` (the interim README commit, unpushed; origin/main is its parent `690ec95da`, unchanged at `git fetch` 2026-12-03). The SVG masters at `013d7014a` equal origin's, so it serves as `bk-before`. Section 1 commits on top, unpushed: 4e5500cb3 (fit), 6d0135e56 (docs), ac3fccec6 (review fixes).
- Fit code: `S/fit.ts` (`referenceNames`, `referenceSvg`, `inkBox` in whole pixels of the 336 px canvas, `searchFit`, `fitTransform`, `computeFitTable`, `--write`/`--check`), `S/fit-references.ts` → `S/fit-references.json`, `S/folders.ts` (registry, keys `folder/id`), `S/taskflow-uses.ts` (`LUCIDE`, `LOGOS`, `REUSED`), `S/fit-preview.ts`. Guard: `packages/pen-icons/src/fit.test.ts` (~1.5 s, timeout 30 s); units: `fit-rule.test.ts`.
- On an owner strike: edit `STAND_INS`/`FIT_EXEMPT` in `S/fit.ts`, then `fit-references.ts`, `fit.ts --write`, `export.ts`, pen-icons `generate`, showcase recopy (only `check` is a changed copy today; script idea: import `PEN_SHOWCASE_SOURCES`, replace each single-quoted literal whose master differs), `fit-preview.ts`, change list.
- Change list was produced by a scratch collector (imports via `git grep "@mobile-apps/pen-icons/icons/<id>\""`, app copies compared byte-for-byte with masters at base, Taskflow call sites = `packages/ui` files containing `PenIcon` and `"<id>"`); every BST and Rookshade copy matched a master.
- Lucide reference markup: `S/taskflow-baseline.json` (lucide-react 0.577.0) first, else `node_modules/lucide-react-native` 1.27.0.
- Screenshot helper that worked: playwright-core at `~/.bun/install/global/node_modules/playwright-core/index.mjs`, `chromium.connectOverCDP(<endpoint from taskflow-cli browser open>)`.

## Deviations from the plan

- Section 1: tests were written alongside the code rather than strictly first (review-fix tests were red first). `FIT_EXEMPT` and the table key drawings by `folder/id` (the SVG path), not bare id. The guard's bounds check is the plan's [0.5, 23.5] in whole pixels (30..306 px); no separate one-pixel slack. `export.ts --check` runs the full fit recompute (about 1.5 s) rather than a cheaper staleness hash. Logo references keep their own colours in the preview (Kimi's blue); measurement uses alpha only.
