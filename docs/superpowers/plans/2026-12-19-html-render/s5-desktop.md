# Section 5: Desktop page frame, full screen, theme

**Implementer:** Neon. **Review:** Sol (Mode A). Can run in parallel with Section 6 after Section 3.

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
- Modify `packages/session-ui/src/media/media-items.ts` / the lightbox only if needed so `open-image` can show a `data:image/*` URI as a `direct` item (images only).

## Interfaces

**Consumes:** Section 1's `SdkHtmlRender`, `htmlRenderFrameHeight`, `createHtmlRenderHeightFollower`, `htmlRenderThemeFromCssVariables`, `htmlRenderThemeFragment`, `htmlRenderThemeMessage`, `readHtmlRenderContentHeight`, `readHtmlRenderLinkRequest`, `readHtmlRenderImageRequest`, `readHtmlRenderEscape`, `htmlRenderResult`, `HTML_RENDER_FULLSCREEN_PARAM`, `HTML_RENDER_CONTAIN_SCROLL_FRAGMENT`; TSK-20's `useMediaUrl(resource)`, `openExternalUrl(host, url)`, the lightbox opener in `MediaContext`.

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
- **URL:** `useMediaUrl({ kind: "html-render", renderId })` on the backend's origin. The first ready URL is kept for the frame's life, so a re-mint never reloads it. Inline: `src = url + htmlRenderThemeFragment(theme) + HTML_RENDER_CONTAIN_SCROLL_FRAGMENT`; the dialog omits the contain-scroll fragment (t3code passes it only inline, `HtmlRenderFrame.tsx:96`). The theme in `src` is the theme at mount and never changes.
- **Iframe:** `sandbox="allow-scripts allow-forms"`, `allow="fullscreen"`, `loading="lazy"` inline and `eager` in the dialog, `color-scheme` light until load to avoid a white flash.
- **Height:** `htmlRenderFrameHeight(render, width, liveHeight)`, with the width from a `ResizeObserver` and the live height passed through `createHtmlRenderHeightFollower()`. A module-level LRU (200 entries, keyed by `renderId`) remembers the last height so a remount opens at it.
- **Theme:** the frame posts `htmlRenderThemeMessage(theme)` on every theme change and on `load`. It never changes `src`.
- **Bridge:** listener on the frame's `ownerDocument.defaultView`, attached in `useLayoutEffect`. `open-link` → `openExternalUrl(host, url)` and reply `htmlRenderResult(id)`. `open-image` → the lightbox. `escape` → close the dialog if open. In the dialog, `onLoad` focuses the frame's content window when the frame element is focused (t3code :525-534), so Escape inside the page reaches the bridge.
- **Full screen:** a dialog card `min(92vw, 1176px)` wide, height capped at `min(86vh, 100vh - 160px)`, zoom 0.5–2 in 0.25 steps (CSS `zoom`, layout width `width / zoom`). It re-mints when fewer than 5 minutes remain and adds `?fullscreen` (`HTML_RENDER_FULLSCREEN_PARAM`). An unhandled Escape closes it.
- **States:** "Loading page…" before the URL is ready; "Page unavailable" with Retry when minting fails or the frame errors.

## Tasks

### Task 5.1: Bridge, theme hook, frame height

- [ ] **Step 1: Write failing tests** (one file per module, run one at a time from the repo root):
  - `html-render-bridge.test.ts`: a size message from the frame → `{kind:"height"}` even when unfocused; the same from another window → ignore; `open-link` from an unfocused frame → ignore; focused without user activation → ignore; focused with it → `open-link` carrying a reply for its id; `javascript:` link → ignore; `open-image` follows the same focus and activation rules; Escape from the focused frame **without** activation → `escape`; Escape from an unfocused frame → ignore; Escape while the image viewer is open → ignore; a keydown for `k` or `Enter` → ignore.
  - `HtmlRenderDocument` (DOM test): a page that handles Escape itself (`preventDefault` in its own listener) does not close the dialog; a second, unhandled Escape does (port t3code `BrowserDocumentFrame.browser.test.tsx:50-87`). The inline frame's `src` contains `contain-scroll` and the dialog's does not.
  - `use-html-render-theme.test.ts`: with `--background: #101010` and `data-theme="dark"` on the root → `appearance "dark"`, `variables["--background"] === "#101010"`; changing the root style updates the hook's value. **Review Focus 5:** a rendered `HtmlRenderDocument` posts a `host-context-changed` message to its frame when the theme changes, and its `src` attribute is unchanged.
- [ ] **Step 2: Run** → fails.
- [ ] **Step 3: Implement** `html-render-bridge.ts`, `use-html-render-theme.ts`, `HtmlRenderDocument.tsx`.
- [ ] **Step 4: Run** → passes.
- [ ] **Step 5: Commit** `feat(session-ui): html render document, bridge and live theme`.

### Task 5.2: Frame, dialog, timeline

- [ ] **Step 1: Write failing tests:**
  - `HtmlRenderFrame.test.tsx`: with `htmlRenderSupported` false → renders nothing; with a minted URL → an iframe whose `src` starts with the URL and contains `#theme=`, and `sandbox` exactly `allow-scripts allow-forms`; a re-mint with a new URL leaves `src` unchanged; "Full screen" opens the dialog, whose iframe URL has `?fullscreen`.
  - `work-group-media` (or the new selector) test: a group with a completed render, a running render and a non-render tool → one entry, the completed one.
  - `SdkTimeline` test: the frame appears after the collapsed group, not inside it.
- [ ] **Step 2: Run** → fails.
- [ ] **Step 3: Implement** `HtmlRenderFrame.tsx`, `HtmlRenderDialog.tsx`, the selector and the timeline change.
- [ ] **Step 4: Run** → passes; `bun run typecheck` → passes.
- [ ] **Step 5: Live check** (dev sandbox, recipe in `handoff.md`), in **both** desktop hosts: the packaged-style Electron app and the browser (Vite) build. An agent renders a page with a three.js scene from a CDN and a chart using `--chart-1`. Check that the scene rotates when dragged, the page recolours when the theme is switched, full screen works, and Escape closes it.
  - **Network fixture:** a render whose script requests `http://127.0.0.1:<backend port>/api/system`, an `http://` address on the LAN and `ws://127.0.0.1:<port>`, plus an `https:` CDN script as the positive control. The `http:`/`ws:` requests are blocked (console shows the CSP refusal), the CDN script runs.
  - Repeat through a remote-backend (SSH tunnel) attach if a second machine is available; otherwise record "SSH tunnel: unverified" for the owner gate in Section 7.
  - Put screenshots in `reviews/s5/`.
- [ ] **Step 6: Commit** `feat(session-ui): show html renders in the chat with full screen`.

## Done when

Tests pass, typecheck and lint (config copy) pass, and the live check is recorded in `handoff.md`.
