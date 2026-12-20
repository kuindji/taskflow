# Final feature correctness review, round 4: live pages in chat (`html_render`)

Do not use web search. Work only from this repository (read-only).

Round 3 (`docs/superpowers/plans/2026-12-19-html-render/reviews/final-review-3.md`) is triaged in `reviews/final-triage.md`. Findings 1 and 2 (ledger eviction after 64 records or completions) and 5 (iOS self-reload stall) are recorded as accepted residuals for the owner; do not re-report them unless you find a sequence that does not need eviction or a page reloading itself. Findings 3 and 4 are fixed by `219a123c` (backend) and `e9c801db` (iOS); diff in `.superpowers/sdd/s7/fix-3.diff`.

Check:
1. Each fix resolves its finding and its test fails without it.
2. Neither fix adds a regression: `render-ledger.ts` substitution is now opt-in (`orIdenticalPage`, set only for completed calls in `tool-render.ts`); `HtmlRenderView.tsx` sends the theme on every document after the first of a WebView mount (`firstDocumentKeyRef`), and the first document still gets no injection when the theme is unchanged.
3. Any real P0/P1 defect in the feature that rounds 1–3 missed and that needs no eviction, with a concrete sequence.

Report each finding with severity (P0 blocker / P1 major / P2 minor / P3 nit), file and line, the input or sequence, and what goes wrong. End with one line: "Clear" if there are no P0/P1 findings, otherwise "Not clear".
