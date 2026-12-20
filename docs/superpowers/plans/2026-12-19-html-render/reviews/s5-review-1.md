**Verdict: Changes required** for Section 5 at `2e3075aa`.

### Blocker (P0)

None.

### Major (P1)

- **Real iframe load failures bypass Retry.** In pinned Chrome, I mounted the production frame and dialog against a local fixture that returned HTTP 404 or 503 after a successful URL mint. Both responses fired `load` with zero `error` events. The inline frame and full-screen dialog displayed the server response without “Page unavailable” or Retry. The backend can return 404 for an expired signed URL or 503 when its media stream limit is reached. A lazy inline frame can therefore freeze a URL that expires before its first navigation and remain stuck after the cache refreshes. The existing Retry test dispatches a synthetic `error`, so it misses this browser behavior. `packages/session-ui/src/html-render/HtmlRenderDocument.tsx:106`, `packages/session-ui/src/html-render/HtmlRenderFrame.tsx:80`, `packages/session-ui/src/html-render/HtmlRenderDialog.tsx:102`, `packages/backend/src/api/routes/media-routes.ts:278`, `packages/session-ui/src/html-render/HtmlRenderFrame.test.tsx:285`

### Minor (P2)

- **The browser test is missing its attribution header.** The license inventory lists the test as a t3code port, and the plan requires a matching source header in each ported file. The inventory and the five production headers are present. `packages/session-ui/src/html-render/html-render-escape.browser.test.ts:1`, `THIRD_PARTY_LICENSES.md:152`
- **The live-check handoff is incomplete.** I inspected all eight saved Vite and Electron screenshots. They show the inline and full-screen layouts, theme and rotation changes, and the CSP fixture outcomes. The handoff still has an empty Section 5 row and lacks the required live-check record, including SSH-tunnel status. SSH tunnel remains unverified in this review. `docs/superpowers/plans/2026-12-19-html-render/handoff.md:34`, `docs/superpowers/plans/2026-12-19-html-render/s5-desktop.md:96`

### Verification

| Check | Result |
|---|---|
| Section 5 `bun test`, one file per run | 37 passed across eight files, including the Escape and contain-scroll test with `TASKFLOW_TEST_CHROME` set |
| Shared URL recovery tests | 4 passed |
| Additional pinned-Chrome fixtures | Confirmed the 404/503 defect. Trusted link clicks received a bridge reply, a `data:image/png` opened in the lightbox, and successive Escapes closed the lightbox and then the render dialog. |
| `bun run typecheck` | Passed |
| Scoped Oxlint with the worktree ignore removed from a temporary config | 17 files, 124 rules, zero diagnostics |
| `bun fmt --check` | Repository-wide check failed on 37 unchanged files. Scoped check passed. |
| `git diff --check da74b4bfb1888857050c4390182029235ebdee4a..2e3075aa` | Passed |

The worktree was clean after the review.
