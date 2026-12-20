# Section 5 Review Triage

## Round 1 (`2e3075aa`, Sol 6.2 high)

1. **Major (P1): Real iframe HTTP 404/503 load failures bypass Retry (`HtmlRenderDocument.tsx`, `HtmlRenderFrame.tsx`, `HtmlRenderDialog.tsx`)**
   - **Verified:** Confirmed. Browsers fire `load` (not `error`) when an `<iframe>` receives HTTP 404 (expired signed URL) or HTTP 503 (media stream limit), and `HtmlRenderDialog` also lacked an unavailable/Retry state.
   - **Fix (test-first):**
     - Add real-browser pinned-Chrome regressions in `html-render-escape.browser.test.ts` mounting the production `HtmlRenderFrame` and `HtmlRenderDialog` against HTTP 404, transient HTTP 503 (same-bucket Retry), and dialog HTTP 404/503 failures.
     - In `HtmlRenderDocument.tsx`, verify after `onLoad` that the page's injected `bootstrap.js` posted its `ui/notifications/size-changed` JSON-RPC handshake (any finite or zero height, within a 250ms grace window after `onLoad`); if not, invoke `onError`. This detects 404, persistent/transient 503, and network error pages without issuing extra HTTP requests on healthy renders.
     - In `HtmlRenderDialog.tsx`, handle `onError` with `"Page unavailable"` + Retry powered by `recoverHtmlRenderUrl` (preserving `?fullscreen` and keeping the inline frame's frozen URL untouched).
2. **Minor (P2): Missing attribution header in `html-render-escape.browser.test.ts`**
   - **Verified:** Confirmed. Adding `// Ported from t3code (MIT): apps/web/src/components/files/BrowserDocumentFrame.browser.test.tsx at 6e8a3394 (HTML render Escape and contain-scroll browser tests).` at line 1.
3. **Minor (P2): `handoff.md` Section 5 status and live-check record**
   - **Verified:** Expected before final handoff; will update `handoff.md` with Section 5 status, commits, Vite + Electron live-check outcomes, CSP residual, and `"SSH tunnel: unverified"` upon clearing review.
