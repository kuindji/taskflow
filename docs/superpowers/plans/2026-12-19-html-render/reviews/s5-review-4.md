**Verdict — Changes required** for Section 5 at `dded88af`.

### Blocker (P0)

None.

### Major (P1)

1. **Snapshots published before `dded88af` fail on a successful reload.** The backend stores the bootstrap inside each HTML snapshot. The desktop accepts the older bootstrap’s size message on first load, but every subsequent load requires the new acknowledgment. In pinned Chrome, a snapshot with the previous bootstrap loaded initially, then showed “Page unavailable” after an HTTP 200 reload. Retry restored the page until the next reload. `packages/backend/src/services/html-render/html-render-service.ts:188`, `packages/session-ui/src/html-render/HtmlRenderDocument.tsx:186`

2. **The 250 ms deadline can discard a healthy page while its script is busy.** I reproduced this in pinned Chrome with a cross-site iframe using the current bootstrap. An HTTP 200 reload stayed mounted in the control run. With a 650 ms JavaScript task scheduled just after the page’s `load` event, the host removed the iframe and showed “Page unavailable” before the page could acknowledge. `packages/session-ui/src/html-render/HtmlRenderDocument.tsx:18`, `packages/session-ui/src/html-render/HtmlRenderDocument.tsx:202`

### Minor (P2)

None.

### Verification

- **60 tests passed**, one file per run. This includes 40 Section 5 tests, all three pinned-Chrome tests with `TASKFLOW_TEST_CHROME` set, 16 shared HTML-render tests, and four URL recovery tests. Both GET/HEAD mismatch regressions passed.
- Asset generation check, repository typecheck, scoped `bun fmt --check`, and the requested `git diff --check` passed.
- Scoped Oxlint checked 18 TypeScript files with zero diagnostics using a temporary config with the worktree exclusion removed. Explicitly including `bootstrap.js` produced type-aware diagnostics. The repository’s lint config excludes JavaScript.
- The read-only review left the worktree clean.
