# Section 4: Headless Chrome, `html_preview`, height measurement

**Implementer:** Neon. **Review:** Sol (Mode A).

t3code sources: `apps/server/src/preview/PreviewBrowser.ts` (447 lines: pinned chrome-headless-shell `158.0.8127.88`, per-platform URL/size/SHA-256 table :4-60, install dir, `executable` / `installed`, install-in-progress error), `apps/server/src/preview/PreviewBrowserHost.ts` (launch diagnostics, `--no-sandbox` env switch), `apps/server/src/htmlRender/headlessChrome.ts` (638 lines: launch flags, CDP over pipe, `Fetch` interception at `http://t3-page.localhost/page.html`, screenshot :572-609, measure :611-638), `apps/server/src/htmlRender/publicProxy.ts` (242 lines), `HtmlRender.ts` `preview` :737-790 and `measure` :565-595, tests `publicProxy.test.ts` and the browser cases in `HtmlRender.test.ts`.

Owner decision (spec, 2026-12-19): the ~100 MB one-time download per backend machine is accepted.

## Files

- Create in `packages/backend/src/services/html-render/`:
  - `preview-browser.ts`: install and locate chrome-headless-shell.
  - `public-proxy.ts`: the SOCKS5 proxy.
  - `headless-chrome.ts`: launch, CDP, screenshot, measure.
  - `browser-slots.ts`: the shared 2-permit, abortable semaphore.
  - `zip-archive.ts`: a promise wrapper over `yauzl` (`lazyEntries: true`, one entry at a time), ported from t3code `apps/server/src/zipArchive.ts` (112 lines). Add `yauzl` and `@types/yauzl` (dev) to `packages/backend/package.json` (pure JS, so `bun build --compile` bundles it on every target). The extract step ports t3code `PreviewBrowser.ts:245-300` exactly: only entries under `chrome-headless-shell-<platform>/`, no `..`, no path escaping the destination, regular files and directories only (unix mode), no encrypted entries, compression store or deflate only, else the whole install fails with "unsafe entry".
  - `__tests__/` for each.
- Modify `html-render-service.ts`: add `preview`, and measure heights in `publish` when Chrome is installed.
- Modify `services/mcp/html-tools.ts`: add `htmlPreviewTool`; register it in the MCP route's tool list (`api/routes/mcp-routes.ts`).
- Modify `packages/backend/src/index.ts` where Section 3 builds `htmlRenderService`: create `createPreviewBrowser({ baseDir: config.baseDir })` and `createBrowserSlots(2)` and pass them to it.
- Modify `THIRD_PARTY_LICENSES.md`: add `yauzl` (MIT), and this section's ported files under the `6e8a3394` t3code entry (Global Constraints).
- Rename t3code identifiers: page host `taskflow-page.localhost`, temp profile prefix `taskflow-html-preview-`, env switch `TASKFLOW_HTML_PREVIEW_SANDBOX=0` for `--no-sandbox`.

**Isolation controls to port exactly** (t3code `headlessChrome.ts`; each is pinned by a test below):
- Launch flags (:195-210): `--headless=new --remote-debugging-pipe` (or the port fallback below) `--no-first-run --no-default-browser-check --disable-gpu --hide-scrollbars --mute-audio --block-new-web-contents --proxy-server=socks5://127.0.0.1:<proxy port> --proxy-bypass-list=<-loopback> --force-webrtc-ip-handling-policy=disable_non_proxied_udp [--no-sandbox] --user-data-dir=<temp profile> about:blank`.
- Per page (:457-478): `Page.addScriptToEvaluateOnNewDocument` (runImmediately) deletes `RTCPeerConnection` and `webkitRTCPeerConnection`; `Fetch.enable` with patterns `[{ urlPattern: "http://taskflow-page.localhost/*" }, { urlPattern: "*", resourceType: "Document" }]`.
- `Fetch.requestPaused` (:300-319): fulfil only the exact page URL, with the page bytes and `Content-Security-Policy: HTML_RENDER_PAGE_CSP` (so the preview obeys the same rules as the clients); continue subframe documents of other origins (they go through the proxy); cancel other main-frame document navigations with a fulfilled 204 response and settle the original load once that acknowledgement arrives, so the original page remains visible; fail other intercepted requests with `AccessDenied` (including other subresource paths on the page origin). Owner requested preserving the page without an error screenshot on 2026-12-20.
- Profile: a temp dir with the prefix above, removed recursively on every path (:559-570).
- Concurrency: one 2-permit semaphore shared by preview and measurement (`HtmlRender.ts:516, 534, 547`); the measurement timeout covers the wait for a permit too.

## Interfaces

**Consumes:** Section 2's `HtmlRenderService`, `HtmlRenderError`, `readPageFile`, `rejectViewportHeight`, `inlineLocalImages`; Section 1's constants, `htmlRenderThemeFromCssVariables`, `HTML_RENDER_MEASURE_FONTS`; Section 3's `McpTool`.

**Produces:**

```ts
// preview-browser.ts
export interface PreviewBrowser {
    installed(): string | null;               // executable path if present; never installs
    executable(signal?: AbortSignal): Promise<string>; // installs on demand; an abort stops the wait (the
                                              // download keeps going for the next caller); waits ≤ 45 s, then
                                              // HtmlRenderError("unavailable", "Taskflow is installing its headless browser (…). Try again in a minute.")
}
export function createPreviewBrowser(opts: { baseDir: string }): PreviewBrowser;
// Install dir <baseDir>/tools/chrome-headless-shell/<platform>/<version>/; download from Chrome for
// Testing, verify size + SHA-256 from the pinned table (copied from t3code), extract, chmod +x.
// Unsupported platform → HtmlRenderError("unavailable", "…not supported on this platform").

// public-proxy.ts
export function startPublicProxy(opts?: { onRefused?: (host: string) => void }): Promise<{ port: number; close(): Promise<void> }>;
// SOCKS5 on 127.0.0.1:0; refuses private, loopback, link-local, CGNAT, 198.18/15 and the host's own addresses.

// headless-chrome.ts
export function captureHtmlScreenshot(executable: string, html: string, opts: {
    width: number; theme: HtmlRenderTheme; signal: AbortSignal;
    profileRoot?: string; onProxyRefused?: (host: string) => void;   // test hooks; onProxyRefused goes to startPublicProxy
}): Promise<{
    png: Uint8Array; width: number; height: number; contentHeight: number; capturedHeight: number;
    consoleMessages: { level: "log" | "info" | "warning" | "error"; text: string }[];
}>;
export function measureHtmlHeights(executable: string, html: string, opts: {
    theme: HtmlRenderTheme; signal: AbortSignal; profileRoot?: string;
}): Promise<[number, number][]>;
// The service passes deps.baselineTheme(HTML_RENDER_MEASURE_FONTS).dark (t3code MEASURE_FRAGMENT,
// HtmlRender.ts:519-521), so measured heights use the Arial-metric fonts the clients fall back to.
// Both own one Chrome process, one proxy and one profile dir for their call. On abort (or any
// error) they kill Chrome, close the proxy, remove the profile, and only then reject; the promise
// never settles before cleanup has finished.

// browser-slots.ts
export interface BrowserSlots {
    run<T>(signal: AbortSignal, work: (signal: AbortSignal) => Promise<T>): Promise<T>;
    // At most 2 `work`s at once. Aborted while queued → removed from the queue, rejects, `work`
    // never starts. Aborted while running → the signal reaches `work`; the permit is released only
    // after `work` settles (i.e. after its cleanup).
}
export function createBrowserSlots(limit: number): BrowserSlots;

// html-render-service.ts (additions)
export interface HtmlRenderPreviewInput { html?: string; path?: string; width?: number; appearance?: "dark" | "light" }
export interface HtmlRenderPreviewResult {
    width: number; contentHeight: number; capturedHeight: number;
    consoleMessages: { level: "log" | "info" | "warning" | "error"; text: string }[];
    missingImages?: string[];
    screenshot: { mimeType: "image/png"; data: Uint8Array; width: number; height: number };
}
export interface HtmlRenderService {
    publish(…): Promise<SdkHtmlRender>;        // now with `heights` when installed() and measuring succeeds in time
    preview(sessionId: string, input: HtmlRenderPreviewInput): Promise<HtmlRenderPreviewResult>;
    readonly ledger: HtmlRenderLedger;
}
// createHtmlRenderService deps gain: browser: PreviewBrowser; slots: BrowserSlots; capture/measure
// functions (default the real ones; tests inject fakes); measureTimeoutMs (default 6000);
// previewDeadlineMs (default 90_000). Each deadline is one AbortController whose signal goes to
// the install wait, slots.run and the browser call.
```

- `preview`: the same source rules as publish; images missing → reported in `missingImages`, not an error. Width clamped to 240–1,600 (default 728). Appearance from the argument, else `"dark"` with the baseline themes. *(Deviation from t3code, which falls back to the last viewer's theme: Taskflow has no viewer-theme registry. Recorded, not a gap.)* Screenshot clip height `min(contentHeight, 4000)`, console ≤ 20 messages of ≤ 500 characters each, capture timeout 20 s, at most 2 browsers at once (the shared semaphore), and an overall deadline of 90 s covering the install wait (≤ 45 s), the permit wait and the capture, so it always answers inside the endpoint's 120 s HTTP deadline (Section 3).
- `measure` in `publish`: only when `installed()` is non-null; `measureTimeoutMs` (6 s) including the permit wait; on any failure log a warning and publish without `heights`. Never triggers an install.
- `html_preview` tool: input `{ path?, html?, width?, appearance? }` with t3code's schema and descriptions (`tools.ts:28-74`, renamed); annotations `{ title: "Preview HTML", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true }`. Result (t3code `McpHttpServer.ts:993-1063`): `metadata = { width, contentHeight, capturedHeight, consoleMessages, missingImages?, screenshot: { mimeType, width, height } }` (no bytes); `structuredContent = metadata`; `content = [{ type: "text", text: JSON.stringify(metadata) }, { type: "image", data: <base64 PNG>, mimeType: "image/png" }]`. The drivers' existing tool-output image path stores the image, so it shows as a tool thumbnail.

**CDP transport:** t3code uses `--remote-debugging-pipe` on fds 3/4. Step 1 of Task 4.2 checks whether Bun 1.5 `Bun.spawn` (or `node:child_process` under Bun) passes extra pipe fds. If it does, use the pipe. If not, use `--remote-debugging-port=0`, read `DevToolsActivePort` from the profile dir, and connect over WebSocket. Record the choice in `handoff.md`.

## Tasks

### Task 4.1: Preview browser install and the proxy

- [x] **Step 1: Write failing tests:**
  - `preview-browser.test.ts` with an injected fetch and a fake zip: a size mismatch or SHA-256 mismatch → no executable installed and an error; a correct archive → `installed()` returns the path; an archive with a `../x` entry, a symlink entry or an entry outside the platform root → install fails and nothing is left in the install dir; two concurrent `executable()` calls download once; an unsupported platform → "not supported".
  - `public-proxy.test.ts` (port t3code's): CONNECT to 127.0.0.1, 10.0.0.1, 192.168.1.1, 169.254.1.1, 100.64.0.1, 198.18.0.1 and the host's own interface address are refused; a public address is attempted (use a stub resolver/connector so the test needs no network).
- [x] **Step 2: Run** → fails.
- [x] **Step 3: Implement** `preview-browser.ts` and `public-proxy.ts`.
- [x] **Step 4: Run** → passes.
- [x] **Step 5: Commit** `feat(backend): pinned headless Chrome installer and a public-only SOCKS proxy`.

### Task 4.2: Screenshot, measurement, `html_preview`

- [x] **Step 1: Spike the CDP transport** (see above) in a scratch script, not committed. Record the result.
- [x] **Step 2: Write failing tests** in `headless-chrome.test.ts`, skipped unless `TASKFLOW_TEST_CHROME=<path>` is set (so CI without Chrome stays green), plus a run with the real installed browser on this machine. Fixtures are controlled: a temp dir with `secret.txt`, and a local HTTP server on `127.0.0.1:<random port>` that counts requests.
  - a page `<div style="height:900px">` at width 728 → `contentHeight` ≥ 900 and a PNG starting with the PNG signature;
  - `console.error("x")` → a captured `{level:"error", text:"x"}`;
  - **positive control:** an inline script that writes into the DOM and a `data:image/png` image both take effect (visible in the measured height or a console line);
  - **refusals, proven at the layer that refuses them:**
    - CSP (only if the owner keeps the fetch directives; otherwise these move to the proxy list below): `fetch("http://127.0.0.1:<port>/x")`, an `<img>` and an `<iframe>` on the local HTTP server fail with a CSP violation in the console, and the server's request count stays 0.
    - Proxy: `fetch("https://127.0.0.1:<tcp port>/")` (allowed by the CSP, so it reaches the SOCKS proxy) against a raw TCP server that counts connections → the proxy's refusal counter (an injectable hook on `startPublicProxy`) goes up by one and the TCP server sees 0 connections.
    - Interception: `fetch`/`<img>`/`<iframe>` on `file://<tmp>/secret.txt` fail and the secret text never appears in the DOM or console; `location.href = "http://127.0.0.1:<port>/"` leaves the page in place (count stays 0); another path on the page origin is refused.
    - `new RTCPeerConnection` throws or is undefined.
  - **cleanup:** after a capture, after a capture that throws, and after a capture aborted mid-load, no `taskflow-html-preview-*` dir is left under the injected `profileRoot` and no Chrome child process is left running;
  - `measureHtmlHeights` on a fluid page returns 9 pairs, non-increasing in height as width grows.
  - `browser-slots.test.ts`: three `run`s with works that wait → at most 2 run at once, the third starts when one finishes; aborting the queued third → it rejects and its `work` never starts; aborting a running `work` whose cleanup takes 50 ms → the next queued `work` starts only after that cleanup.
  - Non-browser unit tests in `html-render-service.test.ts` (fakes, no Chrome): `publish` with a browser that is not installed → no `heights` and no install attempt; with a measure that only settles on abort and `measureTimeoutMs: 50` → published without `heights`, and the fake saw the abort; a measurement waiting behind two previews times out on `measureTimeoutMs` and never starts; a preview whose install wait never ends answers by `previewDeadlineMs` with the "installing" error; `preview` with a fake capture: a page with a missing image → `missingImages` lists its path; `appearance: "light"` reaches the capture's theme as light, and no `appearance` → dark; no `width` → 728, `width: 100` → 240, `width: 5000` → 1600.
  - `json-rpc.test.ts`: `tools/list` now has both tools, with `html_preview`'s schema and annotations equal to literal values copied from t3code; `html_preview` returns `structuredContent` with `screenshot.{mimeType,width,height}` and no bytes, a text block equal to `JSON.stringify(structuredContent)`, and an image block.
- [x] **Step 3: Run** → fails.
- [x] **Step 4: Implement** `headless-chrome.ts`, `preview`, the measuring `publish`, and `htmlPreviewTool`.
- [x] **Step 5: Run** the tests (with `TASKFLOW_TEST_CHROME` pointing at the installed browser) → pass.
- [x] **Step 6: Live check:** in the dev sandbox, for **each installed agent that passed Task 3.5**, in its default (prompting) permission mode, ask it to preview then render a small chart page. Confirm no approval prompt appears for either tool, the preview thumbnail appears on its tool row and the render item carries `heights`. Add an `html_preview` column to `handoff.md` → "Live agent check"; a prompt or failure gets the Task 3.5 Step 3 treatment.
- [x] **Step 7: Commit** `feat(backend): html_preview and measured render heights through headless Chrome`.

## Done when

Tests pass (browser tests run once with the real browser), typecheck and lint (config copy) pass, and `handoff.md` records the CDP transport choice, the install path, and the live check.


## Owner-approved continuation (2026-12-20)

The owner requested support for Antigravity's offloaded preview images, an explicit tool error for PNGs over 10 MiB, and preserving the original page on refused navigation where possible (otherwise a clear explanation). The latter is verified with a fulfilled 204 for non-page main-frame navigations, acknowledging the interrupted original load before settlement; real browser tests retain the original900px page and zero loopback requests. Restore pinned three-tab measurement concurrency within each single browser process; do not serialize all nine widths under the six-second deadline.

### Antigravity preview image contract

- Preserve the PNG already generated by the backend; do not read provider-selected offload paths. Add an opaque UUID `previewId` to successful preview text/structured metadata and `HtmlRenderPreviewResult`; preserve existing metadata and PNG content block. Mock result fixtures may omit this additive field, but real successful calls must carry it.
- Stage successful <=10 MiB PNGs in the existing budgeted MediaStore at `pending/preview-<UUID>.png`. Keep only descriptors/digests in memory. Registry is session-bound, at most64 pending entries/session, five-minute TTL; expiry, eviction, failure/disposal/teardown release bytes and remove files. Startup removes recognizable unclaimed preview leftovers. No new client resource or HTTP route.
- Reuse/factor existing tool-image bounded write/storage helpers. Add an optional `SdkMediaSink.claimHtmlPreviewImage(itemId, previewId): { image: SdkOutputImage; digest: string } | null`, implemented inside `createToolImageSink` with an injected session-bound registry. Synchronously adopt the staged file at index0 under the existing writer/fencing guards; transfer committed accounting without reserving twice and update the sink's per-item cache. Unknown, consumed, expired or other-session IDs cannot claim.
- ACP fallback is restricted to Antigravity and a merged decoded identity exactly server `taskflow`, tool `html_preview`, terminal completed status and no MCP error. Before emitting completion, parse a bounded balanced JSON metadata object from the output, strictly validate `previewId`, and claim only if the item has no attached image. Seed `imageKeys` with the claimed digest so subsequent inline delivery deduplicates. Reuse the existing balanced JSON scanning rather than writing another scanner; make it an internal shared backend helper if needed. Offload markers remain text and confer no file-read authority.
- Ensure late text chunks carrying the metadata can attach before turn completion using existing synchronous emission paths; repeated/sparse updates retain attached images. Session lifecycle forget mirrors render-ledger cleanup. Successful Claude/Codex inline previews must transfer the same staged PNG into tool-image ownership without a second reservation. Pass the verified successful `previewId` to the inline saver via an optional fifth `SdkMediaSink.saveToolImage` argument; require a session-bound ID and a digest equal to the incoming PNG before adoption at index 0. Reuse the claim/accounting path. Unknown or mismatched IDs fall back to ordinary inline storage without consuming another staged preview; non-preview tools and failed/running calls never claim. Repeated upserts retain the existing image. Unclaimed copies expire or are forgotten.
- Enforce `MEDIA_LIMITS.maxImageBytes` before staging or returning a successful tool response. Too large => `HtmlRenderError("too_large", "Preview PNG exceeds the 10 MiB image limit. Use a smaller width or simplify the page.")`; exact limit allowed. Never resize silently or raise limits.

Tests must cover real offloaded-text shape plus signed URL PNG delivery, repeated/late inline dedup, interleaved IDs, wrong/spoofed identity, running/failed/MCP-error calls, malformed/unknown/cross-session IDs, and no provider-path reads. Cover reservation/fencing/move failure, expiry/eviction/disposal/startup accounting and absence of readable orphan claims. Rerun live Antigravity with prompting mode and confirm `outputImages`, signed PNG GET200, nine render heights and no prompt, then run Sol6.2 review before chaining.

### Round 2 inline quota regression

With storage available for exactly one PNG, both Claude and Codex must complete preview with a stored thumbnail and readable media bytes. A staged preview must not cause a duplicate reservation. Cover both actual driver fixtures, repeated completion/lookup, digest mismatch without sibling consumption, and unrelated/error outputs. This is a correction to single-copy ownership, not a storage-limit increase.
