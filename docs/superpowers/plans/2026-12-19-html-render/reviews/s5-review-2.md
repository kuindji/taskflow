**Verdict — Changes required** for Section 5 at `c3da2a24`.

### Blocker (P0)

None.

### Major (P1)

- **An iframe that reloads after a successful load can still get stuck without Retry.** The first bootstrap message sets `bridgeSeenRef` for the lifetime of the iframe. Every later `load` sees that flag and skips verification, even when the new document is an HTTP 404. I reproduced this in pinned Chrome by serving a healthy page, then returning 404 when it called `location.reload()`, as can happen after its signed URL expires. The failed document stayed mounted with no “Page unavailable” or Retry. Both inline and full-screen frames use this check. Verify each document load independently while still accepting bootstrap messages that arrive before `load`. `packages/session-ui/src/html-render/HtmlRenderDocument.tsx:119`, `packages/session-ui/src/html-render/HtmlRenderDocument.tsx:171`

### Minor (P2)

None. The attribution header is present. The Section 5 handoff update is due after review clears. `docs/superpowers/plans/2026-12-19-html-render/chain.md:39`

### Verification

- **39 tests passed across eight Section 5 files**, one file per run. Both pinned-Chrome tests passed with `TASKFLOW_TEST_CHROME` set, including initial inline 404 and 503 recovery and full-screen 503 Retry. Four additional shared URL-recovery tests passed. The separate reload regression reproduced the P1 above.
- Repository typecheck, scoped Oxlint with the worktree ignore removed, scoped `bun fmt --check`, and the requested `git diff --check` all passed. Lint checked 17 files with zero diagnostics.
- Inspected the eight saved Vite and Electron screenshots. SSH tunnel remains unverified. The worktree was clean after the review.
