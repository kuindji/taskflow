**Verdict — Changes required** for Section 5 at `ef8a4cfe`.

### Blocker (P0)

None.

### Major (P1)

1. **A resize from a stored snapshot can hide a failed reload.** The legacy fallback saves a post-load `size-changed` message and consumes it on the next iframe `load`, even when that load is an HTTP 404. In pinned Chrome, a snapshot with the original bootstrap reported a resize, reloaded into a confirmed 404, and stayed mounted without Retry. The same sequence with the current bootstrap showed Retry. `packages/session-ui/src/html-render/HtmlRenderDocument.tsx:147`, `packages/session-ui/src/html-render/HtmlRenderDocument.tsx:197`

2. **An interrupted load can also hide a failed reload with the current bootstrap.** The parse-time ready signal survives if the page is replaced before its iframe `load` event. In pinned Chrome, I reloaded a page while its HTTPS image was still pending. The replacement returned HTTP 404 and fired the only iframe `load` event. The host accepted the previous document’s ready signal and left the error page mounted without Retry. `packages/session-ui/src/html-render/HtmlRenderDocument.tsx:136`, `packages/session-ui/src/html-render/HtmlRenderDocument.tsx:195`

### Minor (P2)

None.

### Verification

- **60 checked-in tests passed** across 10 files, one file per `bun test` run. All three browser tests ran with `TASKFLOW_TEST_CHROME` set. The shared HTML-render and URL recovery suites also passed.
- Asset generation check, repository typecheck, scoped formatting, and the requested `git diff --check` passed. Scoped Oxlint checked 19 TypeScript files with zero diagnostics using a temporary config with the worktree exclusion removed.
- The two additional pinned-Chrome cases reproduced both findings. The worktree is clean.
