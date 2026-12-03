# Handoff: Pen icon fit

Keep this file short. It is the only state carried between sessions. No narrative.

Plan: `../2026-12-03-pen-icon-fit.md`. Chain: `chain.md`. BearingKind clone: `~/Projects/BearingKind/main`. Predecessor: TSK-7 (`../2026-12-02-pen-icons/`).

## Next step

**Stopped: plan review round cap (3) reached with a confirmed blocker + 3 majors**, all folded (`reviews/round-3-triage.md`): gate-1 refusal now blocks product adoption until the owner picks a route at gate 2; canvas 336 px (was 288, wrong px/unit) and measurement on the exported body; shared `referenceSvg` (Lucide stroke attrs, per-use fill, logo viewBox normalisation, `Circle` → `CircleIcon` alias); bounds-limited = largest feasible quantised scale, guard checks it; `help` not exempt; drift check + adoption replay before the `main/` push. Owner decides: accept the folded plan and restart the chain at **Implement Section 1**, or ask for a round 4 review.

## Status

| # | Step | Status | Commits |
|---|---|---|---|
| – | Plan reviews | round 1 done (3B 6M 3m, all folded); round 2 done (1B 6M 3m, all folded); round 3 done (1B 3M 3m, all folded, cap reached) | |
| 1 | Fit rule, table, guard, masters (gate 1) | | |
| 2 | Captures (gate 2) | | |
| 3 | Push main/, adopt in product clones | | |
| 4 | Taskflow re-sync | | |

## Owner picks

- 2026-12-03: size to fit (per-icon, not a global viewBox change). Fix at the source in BearingKind so every app gets it; changed places in other apps are previewed with their capture tooling and listed per app before push.
- 2026-12-03: the rule must be written down and enforced in scripts, because TaskTray is about to switch to Pen icons.

## Facts for the next step

- BK `main/` has one local unpushed commit from planning: 013d7014a (interim README Size note); Section 1 Task 4 replaces it. Section 1 starts with `git fetch origin && git rebase origin/main` (a local commit makes `--ff-only` fail if origin moved); base = HEAD after that.

- Measurement that started this (2026-12-03, rsvg-convert at 240 px, 10% fuzz trim): Pen/Lucide max-extent ratio over 27 Taskflow pairs, mean 0.937; lowest play 0.72, edit 0.73, pause 0.76, stop 0.85, server 0.86, copy 0.87, archive 0.89, folder-open/globe 0.92. Per-folder mean max-extent of all BK drawings: top 19.75, journal 19.16, taskflow 19.69, rookshade 19.80 (units of 24); Lucide mean over the same 27: 20.22.
- Lucide reference markup: `S/taskflow-baseline.json` (lucide-react 0.577.0, Taskflow's names); `node_modules/lucide-react-native` 1.27.0 for the rest.
- Every `IconDef` has `current` (art.ts: 48 `lucide:`, 11 `mdi:`, 6 `sf:`, 8 `emoji:`, 1 `text:`, rest `none`); Taskflow's reuse map is `LUCIDE` in `S/taskflow-preview.ts`.
- `mapArt(art, { s, o }, wk)` in `S/geom.ts` scales geometry; line widths scale by `wk` only.

## Deviations from the plan
