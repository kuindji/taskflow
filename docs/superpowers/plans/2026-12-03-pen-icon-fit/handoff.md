# Handoff: Pen icon fit

Keep this file short. It is the only state carried between sessions. No narrative.

Plan: `../2026-12-03-pen-icon-fit.md`. Chain: `chain.md`. BearingKind clone: `~/Projects/BearingKind/main`. Predecessor: TSK-7 (`../2026-12-02-pen-icons/`).

## Next step

**Plan review round 5.** No round cap (owner, see `chain.md` round rule). Round 4's folds (`reviews/round-4-triage.md`): fixed Adoption recipe in `03-adopt.md` used by Section 2, the pre-push replay and adoption; per-consumer route at gate 2, no push without one; deterministic linear scale scans over `[1.001, S_hi]` (ascending for ratio ≥ 1.0, else descending → `boundsLimited`), one translate rule, guard re-proves every `boundsLimited` entry via the shared `fitTransform`; Taskflow sync + `bun.lock` + `scripts/assets` in gate2 inputs and the pre-push replay; `worktree remove --force`; `referenceSvg(use, ink)` + themed preview; Sleep Test identity, own-device shutdown; scoped `bun fmt` in dirty clones. Round N checks these hold. A confirmed blocker: next step is round N+1. No blocker: fold any majors/minors, next step "Implement Section 1".

## Status

| # | Step | Status | Commits |
|---|---|---|---|
| – | Plan reviews | round 1 done (3B 6M 3m, all folded); round 2 done (1B 6M 3m, all folded); round 3 done (1B 3M 3m, all folded, cap reached); round 4 done (1B 2M 5m, all folded) | |
| 1 | Fit rule, table, guard, masters (gate 1) | | |
| 2 | Captures (gate 2) | | |
| 3 | Push main/, adopt in product clones | | |
| 4 | Taskflow re-sync | | |

## Owner picks

- 2026-12-03: after round 3 hit the cap, keep reviewing (round 4, 5, …) until a round has no confirmed blocker; then fold what it found and go to Section 1.
- 2026-12-03: size to fit (per-icon, not a global viewBox change). Fix at the source in BearingKind so every app gets it; changed places in other apps are previewed with their capture tooling and listed per app before push.
- 2026-12-03: the rule must be written down and enforced in scripts, because TaskTray is about to switch to Pen icons.

## Facts for the next step

- BK `main/` has one local unpushed commit from planning: 013d7014a (interim README Size note); Section 1 Task 4 replaces it. Section 1 starts with `git fetch origin && git rebase origin/main` (a local commit makes `--ff-only` fail if origin moved); base = HEAD after that.

- Measurement that started this (2026-12-03, rsvg-convert at 240 px, 10% fuzz trim): Pen/Lucide max-extent ratio over 27 Taskflow pairs, mean 0.937; lowest play 0.72, edit 0.73, pause 0.76, stop 0.85, server 0.86, copy 0.87, archive 0.89, folder-open/globe 0.92. Per-folder mean max-extent of all BK drawings: top 19.75, journal 19.16, taskflow 19.69, rookshade 19.80 (units of 24); Lucide mean over the same 27: 20.22.
- Lucide reference markup: `S/taskflow-baseline.json` (lucide-react 0.577.0, Taskflow's names); `node_modules/lucide-react-native` 1.27.0 for the rest.
- Every `IconDef` has `current` (art.ts: 48 `lucide:`, 11 `mdi:`, 6 `sf:`, 8 `emoji:`, 1 `text:`, rest `none`); Taskflow's reuse map is `LUCIDE` in `S/taskflow-preview.ts`.
- `mapArt(art, { s, o }, wk)` in `S/geom.ts` scales geometry; line widths scale by `wk` only.

## Deviations from the plan
