# Plan review, round 3: TSK-7 Pen icons

You are reviewing an implementation plan before any code is written. Do not edit files; report only.

## What to read

Taskflow repo (cwd, `/Users/kuindji/Projects/taskflow`):
- Spec: `docs/superpowers/specs/2026-12-02-pen-icons-design.md`
- Plan index: `docs/superpowers/plans/2026-12-02-pen-icons.md` (Global Constraints, Cross-section interfaces, Review Focus)
- Section files: `docs/superpowers/plans/2026-12-02-pen-icons/01-candidates.md`, `02-export.md`, `03-taskflow-swap.md`, `04-app-icons.md`
- `handoff.md` and `chain.md` in the same folder (process context only; don't review their process).

BearingKind repo (read-only, `~/Projects/BearingKind/main`): the Pen sketch code under `assets/baby-sleep-tracker/icons/source/` (`geom.ts`, `art.ts`, `render.ts`, `export.ts`, `app-icon.ts`, any candidates page), the exported SVGs under `assets/baby-sleep-tracker/icons/`, and `packages/pen-icons/`.

## What to check, against the real code of both repos

1. Every claim the plan makes about existing code: file paths, function names and signatures, exported symbols, test names, counts (e.g. `writeIconExport(root)` returning 83), Lucide icon names and their call sites in `packages/ui/src`, class names used for sizes, `fill-current` / `animate-spin` sites, scripts and build paths under `electron/build/`.
2. Completeness of the Lucide → Pen mapping: grep `packages/ui/src` (and anywhere else in Taskflow that imports `lucide-react`, including other packages, electron, tui) for every imported icon name and alias; report any name the table misses, and any non-UI-package usage the plan ignores. Also find every agent-logo site and every inline `<svg>` the spec says must be replaced.
3. Feasibility and correctness of the design: per-instance SVG id rewriting (the `__PEN__` token approach, clipPath/mask/url(#...) and href references, `display:none` instances), light vs regular uid scheme in `render.ts`, the byte-identical guarantee for existing exported SVGs when `Pen` gains `name`, the sync script reading BearingKind without the build depending on it, removal of `lucide-react` from package.json, and the app/menu bar icon pipeline (sharp / rsvg-convert / iconutil, tray template images).
4. Ordering and handoffs between sections: does each section produce exactly what the next consumes? Are tests specified test-first with concrete commands? Will each section's verification commands actually run in these repos (check package.json scripts, `typecheck:assets`, oxlint config, `bun test` paths)?
5. Contradictions between the spec and the plan, or between sections.
6. The Review Focus items in the plan index: are they actually pinned by the tests the plan names?

## Rounds 1 and 2 fixes

Earlier rounds' findings and their fixes are in `docs/superpowers/plans/2026-12-02-pen-icons/reviews/round-1.md`, `round-1-triage.md`, `round-2.md` and `round-2-triage.md` (same folder). The spec's Amendments heading has a section per round. Check each confirmed fix holds in the spec and section files, and that the fixes introduced no new contradiction. Don't re-report a finding that is fixed; do report one whose fix is missing, partial or wrong, and anything earlier rounds missed. Rejected findings were rejected with a reason in the triage files; re-raise one only with new evidence.

## Report format

Markdown. Three headings: **Blockers**, **Majors**, **Minors**. Each finding: one-line title, the evidence with file:line references (from the plan and from the real code), and the concrete fix you suggest. A blocker means the plan cannot be implemented as written or would produce wrong results; a major means it would cause real rework or a visible defect; minors are everything else. Say "None" under a heading if empty. Don't pad; don't restate the plan.
