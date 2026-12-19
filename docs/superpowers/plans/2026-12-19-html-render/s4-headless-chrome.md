# Section 4: Headless Chrome, `html_preview`, height measurement

**Implementer:** Neon. **Review:** Sol (Mode A).

t3code sources: `apps/server/src/preview/PreviewBrowser.ts` (447 lines: pinned chrome-headless-shell `158.0.8127.88`, per-platform URL/size/SHA-256 table :4-60, install dir, `executable` / `installed`, install-in-progress error), `apps/server/src/preview/PreviewBrowserHost.ts` (launch diagnostics, `--no-sandbox` env switch), `apps/server/src/htmlRender/headlessChrome.ts` (638 lines: launch flags, CDP over pipe, `Fetch` interception at `http://t3-page.localhost/page.html`, screenshot :572-609, measure :611-638), `apps/server/src/htmlRender/publicProxy.ts` (242 lines), `HtmlRender.ts` `preview` :737-790 and `measure` :565-595, tests `publicProxy.test.ts` and the browser cases in `HtmlRender.test.ts`.

Owner decision (spec, 2026-12-19): the ~100 MB one-time download per backend machine is accepted.

## Files

- Create in `packages/backend/src/services/html-render/`:
  - `preview-browser.ts`: install and locate chrome-headless-shell.
  - `public-proxy.ts`: the SOCKS5 proxy.
  - `headless-chrome.ts`: launch, CDP, screenshot, measure.
  - `__tests__/` for each.
- Modify `html-render-service.ts`: add `preview`, and measure heights in `publish` when Chrome is installed.
- Modify `services/mcp/html-tools.ts`: add `htmlPreviewTool`; register it in the MCP route's tool list.
- Rename t3code identifiers: page host `taskflow-page.localhost`, temp profile prefix `taskflow-html-preview-`, env switch `TASKFLOW_HTML_PREVIEW_SANDBOX=0` for `--no-sandbox`.

## Interfaces

**Consumes:** Section 2's `HtmlRenderService`, `HtmlRenderError`, `readPageFile`, `rejectViewportHeight`, `inlineLocalImages`; Section 1's constants, `htmlRenderThemeFromCssVariables`, `HTML_RENDER_MEASURE_FONTS`; Section 3's `McpTool`.

**Produces:**

```ts
// preview-browser.ts
export interface PreviewBrowser {
    installed(): string | null;               // executable path if present; never installs
    executable(): Promise<string>;            // installs on demand; waits ≤ 45 s, then
                                              // HtmlRenderError("unavailable", "Taskflow is installing its headless browser (…). Try again in a minute.")
}
export function createPreviewBrowser(opts: { baseDir: string }): PreviewBrowser;
// Install dir <baseDir>/tools/chrome-headless-shell/<platform>/<version>/; download from Chrome for
// Testing, verify size + SHA-256 from the pinned table (copied from t3code), extract, chmod +x.
// Unsupported platform → HtmlRenderError("unavailable", "…not supported on this platform").

// public-proxy.ts
export function startPublicProxy(): Promise<{ port: number; close(): Promise<void> }>;
// SOCKS5 on 127.0.0.1:0; refuses private, loopback, link-local, CGNAT, 198.18/15 and the host's own addresses.

// headless-chrome.ts
export function captureHtmlScreenshot(executable: string, html: string, opts: {
    width: number; theme: HtmlRenderTheme;
}): Promise<{
    png: Uint8Array; width: number; contentHeight: number; capturedHeight: number;
    consoleMessages: { level: "log" | "info" | "warning" | "error"; text: string }[];
}>;
export function measureHtmlHeights(executable: string, html: string): Promise<[number, number][]>;

// html-render-service.ts (additions)
export interface HtmlRenderPreviewInput { html?: string; path?: string; width?: number; appearance?: "dark" | "light" }
export interface HtmlRenderService {
    publish(…): Promise<SdkHtmlRender>;        // now with `heights` when installed() and measuring succeeds in 6 s
    preview(sessionId: string, input: HtmlRenderPreviewInput): Promise<{
        width: number; contentHeight: number; capturedHeight: number;
        consoleMessages: { level: string; text: string }[];
        missingImages?: string[];
        png: Uint8Array;
    }>;
    readonly ledger: HtmlRenderLedger;
}
```

- `preview`: the same source rules as publish; images missing → reported in `missingImages`, not an error. Width clamped to 240–1,600 (default 728). Appearance from the argument, else the backend's baseline appearance (dark). Screenshot clip height `min(contentHeight, 4000)`, console ≤ 20 messages of ≤ 500 characters each, overall timeout 20 s, at most 2 browsers at once (a semaphore shared with measurement).
- `measure` in `publish`: only when `installed()` is non-null; a 6 s timeout; on any failure log a warning and publish without `heights`. Never triggers an install.
- `html_preview` tool: input `{ path?, html?, width?, appearance? }` with t3code's descriptions (`tools.ts:28-74`, renamed). The result is a text block with the JSON metadata (no image bytes) plus an `image` block (`image/png`, base64). The drivers' existing tool-output image path stores it, so it shows as a tool thumbnail.

**CDP transport:** t3code uses `--remote-debugging-pipe` on fds 3/4. Step 1 of Task 4.2 checks whether Bun 1.5 `Bun.spawn` (or `node:child_process` under Bun) passes extra pipe fds. If it does, use the pipe. If not, use `--remote-debugging-port=0`, read `DevToolsActivePort` from the profile dir, and connect over WebSocket. Record the choice in `handoff.md`.

## Tasks

### Task 4.1: Preview browser install and the proxy

- [ ] **Step 1: Write failing tests:**
  - `preview-browser.test.ts` with an injected fetch and a fake zip: a size mismatch or SHA-256 mismatch → no executable installed and an error; a correct archive → `installed()` returns the path; two concurrent `executable()` calls download once; an unsupported platform → "not supported".
  - `public-proxy.test.ts` (port t3code's): CONNECT to 127.0.0.1, 10.0.0.1, 192.168.1.1, 169.254.1.1, 100.64.0.1, 198.18.0.1 and the host's own interface address are refused; a public address is attempted (use a stub resolver/connector so the test needs no network).
- [ ] **Step 2: Run** → fails.
- [ ] **Step 3: Implement** `preview-browser.ts` and `public-proxy.ts`.
- [ ] **Step 4: Run** → passes.
- [ ] **Step 5: Commit** `feat(backend): pinned headless Chrome installer and a public-only SOCKS proxy`.

### Task 4.2: Screenshot, measurement, `html_preview`

- [ ] **Step 1: Spike the CDP transport** (see above) in a scratch script, not committed. Record the result.
- [ ] **Step 2: Write failing tests** in `headless-chrome.test.ts`, skipped unless `TASKFLOW_TEST_CHROME=<path>` is set (so CI without Chrome stays green), plus a run with the real installed browser on this machine:
  - a page `<div style="height:900px">` at width 728 → `contentHeight` ≥ 900 and a PNG starting with the PNG signature;
  - `console.error("x")` → a captured `{level:"error", text:"x"}`;
  - a page that fetches `http://127.0.0.1:<backend port>/api/system` → the request fails (proxy), and the page cannot navigate the top frame away;
  - `measureHtmlHeights` on a fluid page returns 9 pairs, non-increasing in height as width grows.
  - Non-browser unit tests in `html-render-service.test.ts`: `publish` with a fake browser that is not installed → no `heights` and no install attempt; with a fake measure that hangs → published after ~6 s without `heights`.
  - `json-rpc.test.ts`: `tools/list` now has both tools; `html_preview` returns a text block and an image block.
- [ ] **Step 3: Run** → fails.
- [ ] **Step 4: Implement** `headless-chrome.ts`, `preview`, the measuring `publish`, and `htmlPreviewTool`.
- [ ] **Step 5: Run** the tests (with `TASKFLOW_TEST_CHROME` pointing at the installed browser) → pass.
- [ ] **Step 6: Live check:** in the dev sandbox, ask a Claude session to preview then render a small chart page. Confirm the preview thumbnail appears on its tool row and the render item carries `heights`. Note it in `handoff.md`.
- [ ] **Step 7: Commit** `feat(backend): html_preview and measured render heights through headless Chrome`.

## Done when

Tests pass (browser tests run once with the real browser), typecheck and lint pass, and `handoff.md` records the CDP transport choice, the install path, and the live check.
