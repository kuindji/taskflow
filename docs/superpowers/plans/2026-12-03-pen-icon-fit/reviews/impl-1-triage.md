# Section 1 review triage (gpt-6.2-sol, Mode B, diff `impl-1-bk.diff`)

Report: `impl-1-review.md`. 0 blockers, 2 majors, 3 minors. Fixed in BK `ac3fccec6`.

- Major 1, float arithmetic changes fit decisions: **confirmed**. `edit` at 1.432 measured 21.999999999999996 against Pencil's 22 (unit edges subtracted). Fix: `Box` is whole canvas pixels; extents/ratios compare pixel counts; bounds 33..303 px; shift = px / 12 rounded up to 0.01; origin quantised from integer pixels; guard checks the unrounded ratio (`Fitted.ratio`). Test: `fit-rule.test.ts` "ink boxes are whole pixels…" (red before). 18 entries moved (edit 1.433 → 1.432, …), still 71 scaled.
- Major 2, initial `S_hi` bypasses the cap: **confirmed** (code: only the expansion clamped). Fix: clamp from the start. Test: "the cap of 8 holds when the first top of the range is already above it" (stub 2-unit dot; red before).
- Minor, showcase Forms draws only `penUIIcons.check`; change-list intro overpromises: **confirmed** (`forms.tsx:163`). Change list fixed.
- Minor, preview drops Kimi's blue: **confirmed**; logo references now replace only `currentColor` (measurement unaffected: alpha).
- Minor, unused exports: **confirmed** for `STAND_INS`, `TABLE_PATH`, `formatFitTable`, `buildReferences`; also unexported internal types (`FitTransform`, `Candidate`, `FitSearch`, `FitEntry`, `FitTable`, `Fitted`).
