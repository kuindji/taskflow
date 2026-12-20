# Final feature correctness review, round 3: live pages in chat (`html_render`)

Do not use web search. Work only from this repository (read-only).

Context: round 1 (`reviews/final-review-1.md`) reviewed the whole feature (`b89b764d..699875b5`, diff `.superpowers/sdd/s7/feature.diff`); fixes `9d560fbd`, `deec767f`. Round 2 (`reviews/final-review-2.md`) found a regression in the reported-ID fallback, a lost theme after an iOS page reloads itself, and remaining hard-coded MCP server names. Triage: `docs/superpowers/plans/2026-12-19-html-render/reviews/final-triage.md`. The round 2 fixes are the two newest commits on this branch; their diff is `.superpowers/sdd/s7/fix-2.diff`.

Check:
1. Each round 2 finding is resolved and its test fails without the fix.
2. `packages/backend/src/services/html-render/render-ledger.ts`: a reported ID that is no longer in the ledger gets a substitute only when an input match took that ID, and only a record with the same snapshot, path, title and height. Look for any sequence (parallel calls, dropped results, out-of-order or repeated completions, failed calls, eviction at 64 records or 256 taken IDs) where a tool row shows another call's different page, or one record is attached to two rows.
3. `packages/mobile/src/session/html-render/HtmlRenderView.tsx`: the DOM-ready message now resets the theme marker before marking the page ready. Check watchdog, auto-retry, recovery, theme-once per document and reload behaviour (`reviews/s6-triage.md` lists earlier decisions).
4. Any other real P0/P1 defect in the feature that rounds 1–2 missed, with a concrete sequence.

Report each finding with severity (P0 blocker / P1 major / P2 minor / P3 nit), file and line, the input or sequence, and what goes wrong. End with one line: "Clear" if there are no P0/P1 findings, otherwise "Not clear".
