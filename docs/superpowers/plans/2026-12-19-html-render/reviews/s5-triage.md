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

## Round 2 (`c3da2a24`, Sol 6.2 high)

1. **Major (P1): Reloading an iframe after an initial healthy load skips verification (`HtmlRenderDocument.tsx`)**
   - **Verified:** Confirmed. `bridgeSeenRef` stayed `true` for the component lifetime, so a subsequent `location.reload()` that hit HTTP 404 (e.g. after signed URL expiry) fired `load` and skipped verification, even after a dynamic resize in between.
   - **Fix (test-first):**
     - Add real-browser pinned-Chrome regressions in `html-render-escape.browser.test.ts` reproducing a healthy page (including a post-load resize) calling `location.reload()` into HTTP 404 on both inline and full-screen frames, verifying `"Page unavailable"` + Retry appears and recovers on Retry, plus a healthy reload staying mounted.
     - In `HtmlRenderDocument.tsx`, consume `bridgeSeenForLoadRef` on each completed `load` (so a subsequent reload without a new bootstrap signal fails verification after the grace window), and for any subsequent `load` (`completedLoadCountRef >= 1`) where `bridgeSeenForLoadRef` was set (e.g., by an earlier resize of the previous document), also verify the URL with a `cache: "no-store"` `HEAD` probe (abortable on unmount/reload) checking `res.ok` and `text/html` content-type.

## Round 3 (`3a16847e`, Sol 6.2 high)

1. **Major (P1): HEAD probe can misclassify reloads in both directions under transient 503 (`HtmlRenderDocument.tsx`)**
   - **Verified:** Confirmed. Because the backend enforces its 32-stream limit independently on GET and HEAD, after a post-load resize a reload whose GET returns 503 while HEAD returns 200 stays stuck without Retry, and a reload whose GET returns 200 while HEAD returns 503 is falsely replaced with "Page unavailable".
   - **Fix (test-first):**
     - Add real-browser pinned-Chrome regressions in `html-render-escape.browser.test.ts` reproducing both directions after a dynamic resize: (a) reload GET 503 + HEAD 200 must show "Page unavailable" and recover on Retry; (b) reload GET 200 + HEAD 503 must stay mounted and healthy.
     - Remove the `HEAD` probe completely from `HtmlRenderDocument.tsx`. Instead, in `packages/shared/src/utils/html-render/assets/bootstrap.js` (and regenerated `assets.generated.ts`), have the `HOST_CONTEXT_CHANGED_METHOD` handler acknowledge messages that carry a JSON-RPC `id` with `{ jsonrpc: "2.0", id, result: {} }`. On every `load`, `HtmlRenderDocument` sends a fresh per-load `id` alongside `htmlRenderThemeMessage(theme)` and verifies the newly loaded document directly via its own in-document ack (zero extra HTTP requests).

## Round 4 (`dded88af`, Sol 6.2 high)

1. **Major (P1): Legacy stored snapshots (published before `dded88af`) fail on a successful reload (`HtmlRenderDocument.tsx`)**
   - **Verified:** Confirmed. Because `completedLoadCountRef > 0` required the new `id` ack, a snapshot containing the earlier bootstrap (which only posts `size-changed`) failed after an HTTP 200 reload.
2. **Major (P1): A 650ms JS task scheduled right after `load` in a cross-site iframe misses the 250ms post-`load` ack deadline (`HtmlRenderDocument.tsx`)**
   - **Verified:** Confirmed. A post-`load` round-trip probe is queued behind the iframe's own post-`load` JS task, so a 650ms synchronous task blocks the ack past the 250ms deadline.
- **Fix (test-first):**
  - Add pinned-Chrome regressions in `html-render-escape.browser.test.ts` reproducing both: (1) a legacy bootstrap snapshot (no ready signal, only `size-changed`) reloading into HTTP 200, and (2) a cross-site (`localhost` inside `127.0.0.1`) iframe running a 650ms synchronous JS task right after `window.load` on initial load and reload.
  - Replace the post-`load` ping/ack with a one-shot parse-time `PAGE_READY_METHOD` (`taskflow/notifications/ready`) posted synchronously from `bootstrap.js` in `<head>` (once per document lifetime, never on resize, and always enqueued before `DOMContentLoaded`/`load`/post-`load` scripts). In `HtmlRenderDocument.tsx`, consume `readySeenForLoadRef` on every `load`; for legacy snapshots that never sent `PAGE_READY_METHOD`, continue accepting and consuming per-load `SIZE_CHANGED_METHOD`. Zero `HEAD` requests and zero post-`load` round-trip races.

## Round 5 (`ef8a4cfe`, Sol 6.2 high)

1. **Major (P1): Resize from a legacy stored snapshot can hide a failed 404 reload (`HtmlRenderDocument.tsx`)**
   - **Verified:** Confirmed. Any snapshot whose bootstrap emits only `size-changed` (no dedicated ready/unload signal) produces an indistinguishable event stream for a post-load resize followed by a 404 reload vs a 200 reload. Because `html_render` is an unreleased feature on this branch (Section 1's `bootstrap.js` and Section 5's `HtmlRenderDocument` ship together; zero production legacy snapshots exist), the half-legacy `size-changed` fallback should be removed rather than retaining a broken branch.
2. **Major (P1): Interrupted load (pending subresource) followed by a 404 reload inherits the prior document's parse-time ready signal (`bootstrap.js`, `HtmlRenderDocument.tsx`)**
   - **Verified:** Confirmed. Because `PAGE_READY_METHOD` fired during `<head>` parse, interrupting Document #1 while an image was pending left `readySeenForLoadRef` set when Document #2's 404 fired the first iframe `load`.
- **Fix (test-first):**
  - Add a pinned-Chrome regression in `html-render-escape.browser.test.ts` reproducing an interrupted load (pending subresource + `location.reload()` into HTTP 404 -> must show "Page unavailable" + Retry and recover on Retry), while keeping the cross-site 650ms busy-script regression and both 503 GET/HEAD reload regressions.
  - Move `PAGE_READY_METHOD` in `bootstrap.js` to `window.addEventListener("load", ...)` (registered first in `<head>` so it still runs synchronously BEFORE any author `load` handler or 650ms post-`load` script and BEFORE `<iframe onLoad>`, while NEVER firing on an interrupted load or on resize) and also emit `PAGE_UNLOAD_METHOD` (`taskflow/notifications/unload`) on `pagehide` to clear any unconsumed ready flag if a document unloads between `window.load` and `<iframe onLoad>`.
  - Remove the legacy `size-changed` fallback from `HtmlRenderDocument.tsx` so every load (initial and reload) is verified uniformly through `PAGE_READY_METHOD` + `PAGE_UNLOAD_METHOD`.

## Round 6 (`c977f544`, Sol 6.2 high)

- **Verdict:** **Clear** (0 Blocker, 0 Major, 0 Minor). Reviewer independently verified 60 tests across 10 files (including all three pinned-Chrome suites and an additional navigation-from-`load`-handler 404 check for same-site and cross-site frames), asset generator check, repository typecheck, scoped lint (19 TS files, zero diagnostics), scoped formatting, and `git diff --check`.
