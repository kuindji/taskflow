# Review: Pen icon fit, Section 1 implementation (BearingKind `main/`)

You are reviewing an implementation in the BearingKind repo (your working directory, `~/Projects/BearingKind/main`). Read-only: change nothing.

## What was asked

The plan lives in the Taskflow repo:

- Plan index (read Global Constraints, Fit rule, Cross-section interfaces): `/Users/kuindji/Projects/taskflow/docs/superpowers/plans/2026-12-03-pen-icon-fit.md`
- Section 1 (what this commit range implements): `/Users/kuindji/Projects/taskflow/docs/superpowers/plans/2026-12-03-pen-icon-fit/01-fit-rule.md`

## What to review

Commits `013d7014a..HEAD` on `main` (two commits: `feat(icons): fit Pen drawings to the icons they replace`, `docs(icons): Pen icon size rule`). The reviewable diff, without the 71 regenerated SVG masters and 69 regenerated `packages/pen-icons/src/icons/*.generated.ts` modules, is in:

`/Users/kuindji/Projects/taskflow/docs/superpowers/plans/2026-12-03-pen-icon-fit/reviews/impl-1-bk.diff`

Use `git show` / `git diff 013d7014a..HEAD` for the generated files when you need them. Key new files under `assets/baby-sleep-tracker/icons/source/`: `fit.ts` (references, measuring, search, table), `fit-references.ts` (+ `fit-references.json`), `folders.ts` (registry shared by export and fit), `taskflow-uses.ts` (moved out of `taskflow-preview.ts`), `lucide-nodes.ts`, `fit-preview.ts`, `fit.generated.json`; changed `export.ts`. Tests: `packages/pen-icons/src/fit-rule.test.ts` (unit) and `packages/pen-icons/src/fit.test.ts` (the guard).

## Check

1. Does the code implement the Fit rule exactly as the plan index states it? In particular: reference parsing (notes, `filled`/`fill-current`, `STAND_INS`, agent logos, Taskflow reuse map limited to reused drawings, exemptions win), the pinned measurement pipeline (336 px, viewBox `-2 -2 28 28`, density 72, alpha > 64, unit conversion), the search (origin quantised to 0.01, scales as multiples of 0.001, per-axis minimum shift rounded up to 0.01, both-sides overflow fails, replay-and-remeasure, `S_hi` start and ×1.5 expansion with cap 8, ascending then descending linear scans, `boundsLimited`), never shrinking, the 0.95 threshold, and the table contents.
2. Determinism and replay: does `export.ts` write exactly what the search measured (quantised values round-tripping through JSON, `applyFit` with `wk = 1`)? Is `fit.ts --check` / `export.ts --check` / the guard able to catch a stale or incomplete table, and the sharp/libvips version mismatch?
3. The guard (`fit.test.ts`): does it check everything the plan's Guard paragraph lists (exactly one of table/exemption, not stale, fitted ink inside [0.5, 23.5], ratio >= 0.95 or bounds-limited, every bounds-limited entry re-proved: fits and nothing in `(scale, S_hi]` fits), with one search pass per drawing and an explicit timeout?
4. Scope: only drawings with `scale != 1` change (verify `git diff --name-only 013d7014a..HEAD -- ':(glob)assets/baby-sleep-tracker/icons/**/*.svg'` against the table). Nothing under `apps/baby-sleep-tracker`, `apps/rookshade`, `apps/journal`, `packages/journal-*`, `docs/baby-sleep-tracker`, `docs/journal`, `docs/rookshade` changed (clone ownership).
5. `taskflow-preview.ts` still works after `LUCIDE`/`LOGOS`/`REUSED` moved to `taskflow-uses.ts`; the ui-showcase `pen-sources.ts` copy equals its masters.
6. Docs: the README "Size rule" is accurate against the code; `docs/design/pen-icon-fit-changes.md` is correct against the repo (usages, copies' master paths, tab PNG lists) and against the Taskflow repo's `scripts/pen-icons/manifest.ts`.
7. Code quality per BearingKind's `AGENTS.md` (formatting, no unused exports, typed code, no lint suppressions).

Run commands if useful (read-only), e.g. `bun assets/baby-sleep-tracker/icons/source/fit.ts --check`, `bun run test -- --workspace packages/pen-icons` (never a bare `bun test`).

## Report

Sections **Blockers**, **Majors**, **Minors**. Each finding: what is wrong, file:line evidence, a concrete failure scenario, and the fix you suggest. Say explicitly if a section has nothing. Don't pad.
