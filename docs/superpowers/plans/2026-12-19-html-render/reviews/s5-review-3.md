**Verdict — Changes required** for Section 5 at `3a16847e`.

### Blocker (P0)

None.

### Major (P1)

- **The HEAD probe can misclassify the iframe reload in both directions.** After a page resizes, the next `load` can use the previous document’s size message and rely on a separate HEAD request to verify the reload. I reproduced both outcomes in pinned Chrome. When the reload GET returned 503 and HEAD returned 200, the failed iframe stayed mounted without Retry. When the reload GET returned 200 and HEAD returned 503, the healthy iframe was removed and replaced with “Page unavailable.” The backend applies its media stream limit independently to GET and HEAD, so either sequence can occur as load changes. Verify the newly loaded document through its own bootstrap signal. `packages/session-ui/src/html-render/HtmlRenderDocument.tsx:191`, `packages/backend/src/api/routes/media-routes.ts:276`

### Minor (P2)

None.

### Verification

- **40 Section 5 tests passed** across eight files, one file per `bun test` run. All three browser tests ran with `TASKFLOW_TEST_CHROME` set. Four additional URL recovery tests passed.
- `bun run typecheck`, scoped Oxlint with the worktree ignore removed from a temporary config, scoped `bun fmt --check`, and `git diff --check da74b4bfb1888857050c4390182029235ebdee4a..3a16847e` passed. Oxlint checked 17 files with zero diagnostics.
- A separate pinned-Chrome fixture reproduced both 503 cases above. The worktree stayed clean.
