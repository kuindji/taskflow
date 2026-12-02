# Final review triage (gpt-6.2-sol, Mode A, base 553fdd9c)

- [P2] SearchResults mounts Pen `replace` artwork for every match row: **confirmed**. Every result file starts expanded (`search-store.ts:199`), the backend has no match cap, and each row mounted hidden `replace` (14.7 KB) + `close` (2.2 KB) markup, about 34 MB at 2,000 matches (Codex measured 35.6 MB vs 0.71 MB at base). Fixed in 7dff4356: match and file-header rows keep their buttons (keyboard-reachable) and draw the icons once the row is hovered or takes focus (sticky). Test-first: `packages/ui/src/components/panels/SearchResults.test.tsx` (3 tests, red before, green after).

Checks run here: `bun run typecheck` (all packages), `oxlint`, `bun scripts/sync-pen-icons.ts --check`, every changed test file run on its own from the repo root (`ico`, `transform`, `FlowPanel.loop`, `PenIcon`, `filled-states`, `no-lucide`, `SearchResults`, `SearchPanel`): all pass.
