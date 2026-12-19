# Section 5: Desktop page frame, full screen, theme

**Implementer:** Neon. **Review:** Sol (Mode A). Needs Section 4 (its headless Chrome runs the Escape test). Edits no file Section 6 edits.

t3code sources: `apps/web/src/components/chat/HtmlRenderFrame.tsx` (156 lines), `apps/web/src/components/chat/HtmlRenderDialog.tsx` (115 lines), `HtmlRenderDocument` in `apps/web/src/components/files/BrowserDocumentFrame.tsx:349-548`, `apps/web/src/hooks/useHtmlRenderTheme.ts`, the timeline row `TimelineAssistantRows.tsx:423-445`, tests `BrowserDocumentFrame.browser.test.tsx` (HTML render cases). **Not ported:** the canvas lane width setting (`htmlPreviewWidth`), shortcut forwarding, guest pages.

## Files

- Create `packages/session-ui/src/html-render/`:
  - `HtmlRenderFrame.tsx`: the inline frame plus its header row (title and a "Full screen" button).
  - `HtmlRenderDocument.tsx`: the iframe and its bridge.
  - `HtmlRenderDialog.tsx`: full screen.
  - `use-html-render-theme.ts`.
  - `html-render-bridge.ts`: pure message handling, so it can be tested without a DOM frame.
  - tests next to them.
- Modify `packages/session-ui/src/components/SdkTimeline.tsx`: after a work group's `ViewedImagesStrip` (~:319), draw one `HtmlRenderFrame` per item in the group with `kind === "tool_call"`, `status === "completed"` and a `htmlRender`, in item order. Collect them in a selector next to `collectWorkGroupMedia` (`media/work-group-media.ts`), e.g. `collectWorkGroupRenders(itemIds, itemsById): { itemId: string; render: SdkHtmlRender }[]`, serialised the way that selector is so the row doesn't re-render per chunk.
- Read the media capability `htmlRenderSupported` from the session media context (Section 1 adds the field and its producers). Without it, `HtmlRenderFrame` renders nothing, and the tool row stays as today.
- Modify `packages/session-ui/src/media/media-context.ts` and `MediaContext.tsx`: `SessionMedia` gains an optional `viewerOpen?: boolean` (true while the built-in lightbox shows, i.e. `viewer !== null && !openViewerOverride`; add it to the memo deps). `HtmlRenderDocument` passes `imageOpen: useSessionMedia()?.viewerOpen === true` to the bridge, so an Escape that closes the lightbox over the dialog doesn't also close the dialog. The phone's provider leaves it unset (the phone has no page Escape bridge).
- Modify `packages/session-ui/src/media/media-items.ts` / the lightbox only if needed so `open-image` can show a `data:image/*` URI as a `direct` item (images only).

## Interfaces

**Consumes:** Section 1's `recoverHtmlRenderUrl`, `FrozenHtmlRenderUrl`, `MintedMediaUrl.expiresAt`, `SdkHtmlRender`, `htmlRenderFrameHeight`, `createHtmlRenderHeightFollower`, `htmlRenderThemeFromCssVariables`, `htmlRenderThemeFragment`, `htmlRenderThemeMessage`, `readHtmlRenderContentHeight`, `readHtmlRenderLinkRequest`, `readHtmlRenderImageRequest`, `readHtmlRenderEscape`, `htmlRenderResult`, `HTML_RENDER_FULLSCREEN_PARAM`, `HTML_RENDER_CONTAIN_SCROLL_FRAGMENT`; TSK-20's `useMediaUrl(resource)`, `openExternalUrl(host, url)`, the lightbox opener in `MediaContext`.

**Produces:**

```ts
// use-html-render-theme.ts
export function useHtmlRenderTheme(): HtmlRenderTheme;
// Reads Taskflow's CSS variables from document.documentElement (getComputedStyle) and the
// appearance from data-theme; recomputes when documentElement's style/class/data-theme change
// (MutationObserver). Fonts: HTML_RENDER_DEFAULT_FONTS.

// html-render-bridge.ts
export type HtmlRenderBridgeAction =
    | { kind: "height"; height: number }
    | { kind: "open-link"; url: string; reply: object }
    | { kind: "open-image"; src: string; name: string }
    | { kind: "escape" }
    | { kind: "ignore" };
export function htmlRenderBridgeAction(
    data: unknown,
    ctx: { fromFrame: boolean; frameFocused: boolean; userActivated: boolean; imageOpen: boolean },
): HtmlRenderBridgeAction;
// t3code BrowserDocumentFrame.tsx:467-507:
// - not from the frame's window (event.source !== frame.contentWindow) → ignore;
// - size-changed → height (no focus or activation needed);
// - everything else needs frameFocused (frame.ownerDocument.activeElement === frame), else ignore;
// - Escape (readHtmlRenderEscape) → escape when !imageOpen, else ignore. No activation needed:
//   Escape never grants transient activation;
// - open-link / open-image additionally need userActivated (navigator.userActivation.isActive;
//   treat a missing API as active, as t3code does), else ignore;
// - any other keydown or message → ignore.

// HtmlRenderFrame.tsx
export function HtmlRenderFrame(props: { itemId: string; render: SdkHtmlRender }): ReactElement | null;
```

Behaviour (t3code's, with these specifics):
- **URL:** `useMediaUrl({ kind: "html-render", renderId })` on the backend's origin. The frame freezes `{ url, expiresAt }` from the first ready state, so the cache's background re-mints never reload it. It never calls `reportLoadError` (the cache ignores errors for a URL that is no longer its current one). **Recovery** is the only way the frozen URL changes. It is Section 1's `recoverHtmlRenderUrl`, shared with the phone, run on Retry (including Retry after the first mint failed, `current === null`). A different URL replaces the frozen one; the same URL bumps an `attempt` counter, and the iframe is keyed `${url}:${attempt}` so it remounts (t3code mobile `HtmlRenderWebView.tsx:225-241, 275-281`). **Full-screen open** never touches the inline frame's frozen URL (that would reload the inline page behind the dialog and lose its state): when the frozen `expiresAt` is fewer than 5 minutes away, the dialog alone gets `(await cache.mintFresh(sessionId, resource)).url` (t3code `HtmlRenderFrame.tsx:107-115`); otherwise it uses the frozen URL. Inline: `src = url + htmlRenderThemeFragment(theme) + HTML_RENDER_CONTAIN_SCROLL_FRAGMENT`; the dialog omits the contain-scroll fragment (t3code passes it only inline, `HtmlRenderFrame.tsx:96`). The theme in `src` is the theme at mount and never changes.
- **Iframe:** `sandbox="allow-scripts allow-forms"`, `allow="fullscreen"`, `loading="lazy"` inline and `eager` in the dialog, `color-scheme` light until load to avoid a white flash.
- **Height:** `htmlRenderFrameHeight(render, width, liveHeight)`, with the width from a `ResizeObserver` and the live height passed through `createHtmlRenderHeightFollower()`. A module-level LRU (200 entries, keyed by `renderId`) remembers the last height so a remount opens at it.
- **Theme:** the frame posts `htmlRenderThemeMessage(theme)` on every theme change and on `load`. It never changes `src`.
- **Bridge:** listener on the frame's `ownerDocument.defaultView`, attached in `useLayoutEffect`. `open-link` → `openExternalUrl(host, url)` and reply `htmlRenderResult(id)`. `open-image` → the lightbox. `escape` → close the dialog if open. In the dialog, `onLoad` focuses the frame's content window when the frame element is focused (t3code :525-534), so Escape inside the page reaches the bridge.
- **Full screen:** a dialog card `min(92vw, 1176px)` wide, height capped at `min(86vh, 100vh - 160px)`, zoom 0.5–2 in 0.25 steps (CSS `zoom`, layout width `width / zoom`). Its URL is chosen as in **URL** above, plus `?fullscreen` (`HTML_RENDER_FULLSCREEN_PARAM`). An unhandled Escape closes it.
- **States:** "Loading page…" before the URL is ready; "Page unavailable" with Retry when minting fails or the frame errors. Retry runs the recovery above.

## Tasks

### Task 5.1: Bridge, theme hook, frame height

- [ ] **Step 1: Write failing tests** (one file per module, run one at a time from the repo root):
  - `html-render-bridge.test.ts`: a size message from the frame → `{kind:"height"}` even when unfocused; the same from another window → ignore; `open-link` from an unfocused frame → ignore; focused without user activation → ignore; focused with it → `open-link` carrying a reply for its id; `javascript:` link → ignore; `open-image` follows the same focus and activation rules; Escape from the focused frame **without** activation → `escape`; Escape from an unfocused frame → ignore; Escape while the image viewer is open → ignore; a keydown for `k` or `Enter` → ignore.
  - `HtmlRenderDocument` (happy-dom test, props only): the inline frame's `src` contains `contain-scroll` and the dialog's does not.
  - `html-render-escape.browser.test.ts` (**real browser**; happy-dom can't run script inside an iframe, and the escape script ignores untrusted events by design, `escape.js:8`): Section 4's headless Chrome, from `TASKFLOW_TEST_CHROME` (skipped with a logged reason when it's unset, like Section 4's browser tests). The test `Bun.build`s a small host entry that mounts `HtmlRenderDocument` in dialog mode with the real bridge, serves it and a render page (with `HTML_RENDER_ESCAPE_SCRIPT` and the contain-scroll handling) from a local `Bun.serve`, and drives Chrome through a test-local CDP client (`--remote-debugging-port=0`, the port read from `DevToolsActivePort` in a temp profile, Bun's `WebSocket`). Trusted key input via `Input.dispatchKeyEvent`. Port t3code `BrowserDocumentFrame.browser.test.tsx:49-86`:
    - a page that handles Escape itself (`preventDefault` in its own listener) → the dialog stays open;
    - a second, unhandled Escape → the dialog closes (read through `Runtime.evaluate` on the host);
    - inline with `contain-scroll` (port t3code `BrowserDocumentFrame.browser.test.tsx:313-404`; `contain-scroll` only replaces `Element.prototype.scrollIntoView`, `bootstrap.js:128`, and wheel scrolling is deliberately not trapped): a page script calls `scrollIntoView({ block: "nearest" })` on an element inside an inner scrollable container and on one at the top of the frame → the inner container scrolls and the host scroller's `scrollTop` is unchanged.
  - `use-html-render-theme.test.ts`: with `--background: #101010` and `data-theme="dark"` on the root → `appearance "dark"`, `variables["--background"] === "#101010"`; changing the root style updates the hook's value. **Review Focus 5:** a rendered `HtmlRenderDocument` posts a `host-context-changed` message to its frame when the theme changes, and its `src` attribute is unchanged.
- [ ] **Step 2: Run** → fails.
- [ ] **Step 3: Implement** `html-render-bridge.ts`, `use-html-render-theme.ts`, `HtmlRenderDocument.tsx`.
- [ ] **Step 4: Run** → passes.
- [ ] **Step 5: Commit** `feat(session-ui): html render document, bridge and live theme`.

### Task 5.2: Frame, dialog, timeline

- [ ] **Step 1: Write failing tests:**
  - `HtmlRenderFrame.test.tsx`: with `htmlRenderSupported` false → renders nothing; with a minted URL → an iframe whose `src` starts with the URL and contains `#theme=`, and `sandbox` exactly `allow-scripts allow-forms`; a re-mint with a new URL leaves `src` unchanged; "Full screen" opens the dialog, whose iframe URL has `?fullscreen`.
  - `HtmlRenderFrame.test.tsx`, URL recovery: opening full screen with a frozen URL 4 minutes from expiry → the dialog's `src` uses the fresh URL and the inline iframe's `src` and key are unchanged; Retry after an error with a same-URL answer remounts the iframe (its key changes); a background cache refresh to a new URL leaves `src` unchanged.
  - `work-group-media` (or the new selector) test: a group with a completed render, a running render and a non-render tool → one entry, the completed one.
  - `SdkTimeline` test: the frame appears after the collapsed group, not inside it.
  - `MediaContext` test: `viewerOpen` is false, true after `openViewer`, false after the lightbox closes; with an `openViewerOverride` it stays false. A rendered dialog whose bridge receives an Escape while `viewerOpen` is true stays open.
- [ ] **Step 2: Run** → fails.
- [ ] **Step 3: Implement** `HtmlRenderFrame.tsx`, `HtmlRenderDialog.tsx`, the selector and the timeline change.
- [ ] **Step 4: Run** → passes; `bun run typecheck` → passes.
- [ ] **Step 5: Live check** (dev sandbox, recipe in `handoff.md`), in **both** desktop hosts: the packaged-style Electron app and the browser (Vite) build. An agent renders a page with a three.js scene from a CDN and a chart using `--chart-1`. Check that the scene rotates when dragged, the page recolours when the theme is switched, full screen works, and Escape closes it.
  - **Network fixture** (expectations follow the owner's CSP decision recorded in `handoff.md`): a render whose script requests `http://127.0.0.1:<backend port>/api/system`, an `http://` address on the LAN, `ws://127.0.0.1:<port>` and `https://127.0.0.1:<port>`, plus an `https:` CDN script as the positive control, and writes each outcome on the page. With the fetch directives: the `http:`/`ws:` requests are blocked by the CSP (console shows the refusal), the CDN script runs, and the `https:` loopback request is **not** blocked by policy (it fails only for lack of TLS) — record it as the known residual. With the sandbox-only header: record each outcome as observed, with no pass/fail expectation beyond "the page can't read `/api/system`" (no credentials, opaque origin).
  - Repeat through a remote-backend (SSH tunnel) attach if a second machine is available; otherwise record "SSH tunnel: unverified" for the owner gate in Section 7.
  - Put screenshots in `reviews/s5/`.
- [ ] **Step 6: Commit** `feat(session-ui): show html renders in the chat with full screen`.

## Done when

Tests pass (the real-browser Escape test ran once with `TASKFLOW_TEST_CHROME` set), typecheck and lint (config copy) pass, and the live check is recorded in `handoff.md`.
