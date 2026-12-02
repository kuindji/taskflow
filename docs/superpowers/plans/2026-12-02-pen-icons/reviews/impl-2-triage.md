# Section 2 review triage (gpt-6.2-sol, Mode B, BK 2d8bc0709..9e9a2db0b)

Report: `impl-2-review.md`. No blockers or majors.

- Minor, unused `corner` helper in `taskflow-art.ts`: **confirmed** (`tsc --noUnusedLocals -p source` flagged it; the pruning kept it because a comment contains the word). Deleted; `--noUnusedLocals` now clean. BK 390f099b3.
- Minor, README says Taskflow already copies the files into a generated module: **confirmed** (sync script is Section 3). Reworded as upcoming. BK 390f099b3.
- Minor, README lists the preview's sections out of order: **confirmed** (`taskflow-preview.ts` body: light pens, drawings, candidates, reused, sidebar). Reordered. BK 390f099b3.
