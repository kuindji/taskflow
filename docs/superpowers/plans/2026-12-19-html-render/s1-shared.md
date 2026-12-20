# Section 1: Shared contracts and page assets

**Implementer:** Sol 6.1. **Review:** Sol 6.2 (see `chain.md`).

t3code sources (relative to a clone at `6e8a3394`): `packages/shared/src/htmlRender.ts` (614 lines), `packages/shared/src/htmlRender/{bootstrap.js,base.css,escape.js,scrollIntoView.js,openImage.js,nativeOpenImage.js,protocol.ts}`, `scripts/generate-html-render.ts`, tests `packages/shared/src/htmlRender.test.ts`. **Not ported:** `shortcuts.js`, `filePreviewScroll.js`, the `t3/notifications/shortcuts` message, `htmlRenderFileName`, `FILE_PREVIEW_*`, `readHtmlRenderKeyDown`'s shortcut forwarding (only Escape is forwarded), and `htmlRenderReferencesEqual` unless a later section imports it.

## Files

- Create `packages/shared/src/types/html-render.ts`: `SdkHtmlRender`, `HtmlRenderTheme`, `HtmlRenderFonts` (as in the index's Shared Interfaces, plus `HtmlRenderFonts { sans: string; mono: string }`).
- Modify `packages/shared/src/types/media.ts`: `SdkMediaResource` gains `{ kind: "html-render"; renderId: string }`; `mediaResourceKey` gains its case (`[sessionId, kind, renderId]`).
- Modify `packages/shared/src/types/sdk.ts`: `SdkToolCallItem.htmlRender?: SdkHtmlRender` (doc comment: set by the backend when an `html_render` call completes).
- Modify `packages/shared/src/types/system.ts`: `media?: { version: 1; attachments: boolean; htmlRender?: boolean }`.
- **Media capability field (owned here so Sections 5 and 6 edit no common files):**
  - `packages/session-ui/src/types.ts`: `SdkSessionMedia` gains `htmlRenderSupported: boolean`.
  - `packages/session-ui/src/media/media-context.ts` (`SessionMedia`) and both providers (`session-ui/src/media/MediaContext.tsx` `SdkMediaProvider`, memo deps ~:97-113; `packages/mobile/src/session/media/MediaProvider.tsx`) expose it.
  - Producers set it from `SystemInfo.media?.htmlRender === true` and add it to their field-by-field equality checks: desktop `packages/ui/src/stores/backend-store.ts` `publishBackendMedia` (~:283-302), mobile `packages/mobile/src/lib/connection-controller.ts` `setMedia` (~:281-294, built ~:353-357).
- **URL recovery (owned here so Sections 5 and 6 edit no common files):**
  - `packages/session-ui/src/media/media-url-cache.ts`: `MintedMediaUrl` gains `expiresAt: number`, filled by `mintedFrom` from the ready state. Update the assertions and fakes that build a `MintedMediaUrl` without it: `media-url-cache.test.ts` (~:459, 474, 476 `toEqual({ url, revision })`), `packages/mobile/src/session/media/MediaViewerSession.test.ts` (~:61-66, 438-443) and `packages/mobile/src/native/media-file-cache.test.ts` (~:51-57).
  - Create `packages/session-ui/src/html-render/recover-url.ts`, exported from session-ui core:

    ```ts
    export interface FrozenHtmlRenderUrl { url: string; expiresAt: number; attempt: number }
    export function recoverHtmlRenderUrl(cache: MediaUrlCache, sessionId: string, resource: SdkMediaResource,
        current: FrozenHtmlRenderUrl | null): Promise<FrozenHtmlRenderUrl>;
    // next = await cache.mintFresh(sessionId, resource).
    // current === null (the first mint failed) → { url: next.url, expiresAt: next.expiresAt, attempt: 0 }.
    // next.url !== current.url → { url: next.url, expiresAt: next.expiresAt, attempt: current.attempt }.
    // else (a same-bucket re-mint) → { ...current, expiresAt: next.expiresAt, attempt: current.attempt + 1 }.
    // A rejection propagates (the caller shows "Page unavailable").
    ```
- Create `packages/shared/src/utils/html-render/` with:
  - `constants.ts`: the constants below.
  - `reference.ts`: `clampHtmlRenderHeight`, `readHtmlRenderReference`, `htmlRenderFrameHeight`, `createHtmlRenderHeightFollower`, `isHtmlRenderToolName`, `isHtmlPreviewToolName`.
  - `theme.ts`: `htmlRenderThemeFromCssVariables` (t3code's contrast push included; t3code's `htmlRenderTheme` palette builder isn't ported, every caller starts from CSS variables), `htmlRenderThemeFragment`, `htmlRenderThemeMessage`, `HTML_RENDER_DEFAULT_FONTS`, `HTML_RENDER_MEASURE_FONTS`.
  - `bootstrap.ts`: `injectHtmlRenderBootstrap`.
  - `protocol.ts`: `readHtmlRenderContentHeight`, `readHtmlRenderLinkRequest`, `readHtmlRenderImageRequest`, `readHtmlRenderEscape`, `htmlRenderResult`, `HTML_RENDER_ESCAPE_SCRIPT`, `HTML_RENDER_NATIVE_OPEN_IMAGE_SCRIPT`, `HTML_RENDER_CONTAIN_SCROLL_FRAGMENT`.
  - `assets/` (ported page sources: `bootstrap.js`, `base.css`, `escape.js`, `scroll-into-view.js`, `open-image.js`, `native-open-image.js`).
  - `assets.generated.ts` (generated, committed).
  - `index.ts` re-exporting what other packages import.
- Create `scripts/generate-html-render.ts` (repo root `scripts/`): builds the assets with `Bun.build` (IIFE, `target: "browser"`, minified) into `assets.generated.ts`; `--check` exits 1 if the committed file is stale. Add `"html-render:generate"` to the root `package.json` scripts.
- Modify `packages/shared/src/index.ts` (or the package's export map, whichever the package uses for `utils/media-route.ts`) so `@taskflow/shared` exports the new public names.
- Test: `packages/shared/src/utils/html-render/html-render.test.ts`.

## Interfaces

**Produces** (exact names; later sections import them from `@taskflow/shared`):

```ts
// constants.ts
export const HTML_RENDER_MCP_SERVER = "taskflow";
export const HTML_RENDER_TOOL_NAME = "html_render";
export const HTML_PREVIEW_TOOL_NAME = "html_preview";
export const HTML_RENDER_MIN_HEIGHT = 80;
export const HTML_RENDER_MAX_HEIGHT = 2000;
export const HTML_RENDER_MAX_FIT_HEIGHT = 20_000;
export const HTML_RENDER_MAX_TITLE_LENGTH = 200;
export const HTML_RENDER_MAX_INLINE_CHARS = 512_000;
export const HTML_RENDER_MAX_PAGE_BYTES = 25 * 1024 * 1024;
export const HTML_RENDER_MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const HTML_RENDER_MEASURE_WIDTHS = [320, 375, 430, 520, 640, 728, 860, 1000, 1144] as const;
export const HTML_RENDER_COLUMN_WIDTH = 728;
export const HTML_RENDER_MAX_MEASURED_HEIGHTS = 24;
export const HTML_PREVIEW_MIN_WIDTH = 240;
export const HTML_PREVIEW_MAX_WIDTH = 1600;
export const HTML_RENDER_FULLSCREEN_PARAM = "fullscreen";
export const HTML_RENDER_PAGE_CSP =
    "sandbox allow-scripts allow-forms allow-popups allow-downloads; default-src https: data: blob: 'unsafe-inline' 'unsafe-eval'; form-action https:";
    // index Global Constraints (B3, owner-confirmed 2026-12-20)
export const HTML_RENDER_THEME_GUIDE: string;   // t3code htmlRender.ts:280-286, verbatim (5 strings joined by " ")
export const HTML_RENDER_LAYOUT_GUIDE: string;  // t3code htmlRender.ts:288-294, "T3 adds" → "Taskflow adds"

// reference.ts
export function clampHtmlRenderHeight(height: number): number;            // round, clamp 80–2000
export function readHtmlRenderReference(value: unknown): SdkHtmlRender | null;
// renderId must match /^[a-z0-9-]{1,64}$/; title trimmed, "HTML" if empty, cut to 200;
// height clamped; heights: t3code readMeasuredHeights (htmlRender.ts:51-69) — the whole array is
// dropped when it is empty, longer than 24, or any entry is not [integer width 1–10000, finite
// height]; heights are clamped with clampHtmlRenderHeight; the result is sorted by width.
export function htmlRenderFrameHeight(render: SdkHtmlRender, width: number, contentHeight?: number): number;
// Port t3code htmlRender.ts:106-138 exactly (measuredHeight + htmlRenderFrameHeight):
// - contentHeight given → min(20000, max(80, ceil(contentHeight)));
// - no heights → clampHtmlRenderHeight(render.height);
// - measuredHeight(heights, w): first entry with width ≥ w ("above"); none → the last entry's
//   height; else the taller of "above" and the entry before it (or "above" alone on an exact width);
// - cap = render.height when measuredHeight(heights, 728) > render.height, else 2000;
//   result clampHtmlRenderHeight(min(cap, measuredHeight(heights, width))).
export function createHtmlRenderHeightFollower(): (height: number, now: number) => number;
// Port t3code htmlRenderHeightFollower (htmlRender.ts:317-335) exactly: a direction reversal
// (not the first move) is a flip; after 4 flips within 1000 ms, hold max(height, previous) for
// the rest of the frame's life. `now` is injected for tests.
export function isHtmlRenderToolName(toolName: string): boolean;
export function isHtmlPreviewToolName(toolName: string): boolean;
// True for the bare name and these server-prefixed forms, case-sensitive:
// "html_render", "mcp__taskflow__html_render", "taskflow/html_render",
// "taskflow_html_render", "taskflow.html_render" (same set for html_preview).
// Section 3 may add forms its live check finds (record them in handoff.md).

// theme.ts
export const HTML_RENDER_DEFAULT_FONTS: HtmlRenderFonts;  // system stacks (t3code DEFAULT)
export const HTML_RENDER_MEASURE_FONTS: HtmlRenderFonts;  // t3code htmlRender.ts:167-170
export function htmlRenderThemeFromCssVariables(
    vars: Readonly<Record<string, string>>,  // Taskflow's resolved CssVariables (any CSS colour syntax)
    appearance: "dark" | "light",
    fonts?: HtmlRenderFonts,
): HtmlRenderTheme;
// Maps Taskflow names → t3code's guide names: --background, --foreground, --card(+-foreground),
// --popover(+-foreground), --primary(+-foreground), --secondary(+-foreground), --muted(+-foreground),
// --accent(+-foreground), --destructive(+-foreground), --warning(+-foreground),
// --success(+-foreground), --info(+-foreground), --border, --input, --ring, --chart-1..--chart-5 from
// the theme; colours normalised to opaque #rrggbb (translucent values composited over --background).
// Then apply t3code's 3:1 contrast push (`graphicColorOn`) for --accent and --chart-1 against
// --background. Derived tokens (owner decision 2026-12-20, using `mixColors` & `contrastRatio`
// from `themes/color-utils.ts` on the normalised #rrggbb values):
//   --accent-surface            = mixColors(accent, background, 0.15)      (contrast-pushed accent)
//   --accent-surface-foreground = foreground
//   --destructive-surface       = mixColors(destructive, background, 0.14)
//   --warning-surface           = mixColors(warning, background, 0.14)
//   --code-background           = contrastRatio(card, background) < 1.05
//                                   ? mixColors(foreground, background, 0.06) : card
//   --code-foreground           = contrastRatio(card, background) < 1.05 ? foreground : cardForeground
//   --chart-6                   = appearance === "light" ? "#65a30d" : "#a3e635" (t3code FIXED_COLORS)
// Plus --radius "0.625rem" and --font-sans / --font-mono from fonts (default HTML_RENDER_DEFAULT_FONTS).
export function htmlRenderThemeFragment(theme: HtmlRenderTheme): string;   // "#theme=<encoded JSON>"
export function htmlRenderThemeMessage(theme: HtmlRenderTheme): object;    // ui/notifications/host-context-changed

// bootstrap.ts
export function injectHtmlRenderBootstrap(html: string, baseline: { dark: HtmlRenderTheme; light: HtmlRenderTheme }): string;
// t3code htmlRender.ts:513-574, with the baseline themes in <style id="taskflow-theme">
// (dark :root, light inside @media (prefers-color-scheme: light)) instead of T3's palettes.

// protocol.ts
export function readHtmlRenderContentHeight(data: unknown): number | undefined;
export function readHtmlRenderLinkRequest(data: unknown): { id: string | number; url: string } | undefined; // http(s) only
export function readHtmlRenderImageRequest(data: unknown): { src: string; name: string } | undefined;
// Deviation from t3code's isHtmlRenderImageSource (which also takes http(s) and untyped or generic
// data: URIs): only `data:image/<subtype>` sources. The host viewers aren't sandboxed, so an http(s)
// src would let a page make the host fetch LAN/loopback URLs past the page CSP, and the viewers
// render a data: URI only as the type it declares (media-items.ts mediaItemFromDestination).
export function readHtmlRenderEscape(data: unknown): boolean;
// t3code readHtmlRenderKeyDown (htmlRender.ts:418-447) narrowed to Escape: jsonrpc "2.0",
// method "taskflow/notifications/keydown", object params with string `key` AND string `code`,
// key === "Escape". Every other key → false (shortcut forwarding is not ported).
export function htmlRenderResult(id: string | number): object;
export const HTML_RENDER_ESCAPE_SCRIPT: string;          // "<script>…escape.js…</script>"
export const HTML_RENDER_NATIVE_OPEN_IMAGE_SCRIPT: string;
export const HTML_RENDER_CONTAIN_SCROLL_FRAGMENT: string; // "&contain-scroll"
```

The page-side fragment keys change from t3code's `t3-theme` / `t3-contain-scroll` to `theme` / `contain-scroll`; `bootstrap.js` (which reads both, ~:110) and `scroll-into-view.js` read the new keys. The baseline `<style>` id changes from `t3-theme` to `taskflow-theme`, including `bootstrap.js`'s `document.getElementById("t3-theme")` (~:108): it gates the whole page bridge, so a missed rename silently disables theme, height, links, images and scroll containment. The message method names (`ui/notifications/size-changed`, `ui/open-link`, `ui/notifications/host-context-changed`) stay as t3code has them; `t3/notifications/open-image` and `t3/notifications/keydown` become `taskflow/notifications/open-image` and `taskflow/notifications/keydown`.

## Tasks

### Task 1.1: Types and the reference helpers

- [x] **Step 1: Write the failing tests** in `html-render.test.ts` (and update the exact `SdkSessionMedia` `toEqual` in `packages/ui/src/providers/WebSocketProvider.test.tsx` ~:74-78 to include `htmlRenderSupported`; typecheck doesn't catch it):
  - `clampHtmlRenderHeight`: `10 → 80`, `5000 → 2000`, `333.6 → 334`.
  - `readHtmlRenderReference`: accepts `{renderId:"abc-1", title:"  Chart ", height:400}` → title `"Chart"`; rejects `renderId:"../x"` and `"A"` (uppercase); title `""` → `"HTML"`; 25 `heights` pairs → `heights` undefined; `[[640,300],[320,500]]` → sorted `[[320,500],[640,300]]`.
  - `htmlRenderFrameHeight` (values computed from t3code's algorithm): `{height:400}` at width 500 → 400; `{height:400, heights:[[320,900],[640,300]]}` at width 500 → 900 and at width 300 → 900 (measured at 728 is 300 ≤ 400, so the cap is 2000); `{height:400, heights:[[320,900],[728,500]]}` at width 320 → 400 (measured at 728 is 500 > 400, so capped at 400); with `contentHeight: 50000` → 20000. Port t3code's own case verbatim (`htmlRender.test.ts:13-30`): heights `[[728,350],[1000,700],[1144,250]]`, height 600, at widths 1143, 1144, 1145, 1300 → 700, 250, 250, 250.
  - `readHtmlRenderReference` heights: one invalid entry (`[0,300]` or `[320,NaN]`) drops the whole array; `[]` → undefined; a height of 5000 → 2000.
  - `createHtmlRenderHeightFollower`: heights 100, 200, 100, 200, 100, 200 at t = 0, 100, 200, 300, 400, 500 → returns 100, 200, 100, 200, 100, 200 (the first move is not a flip; flips land at 200, 300, 400, 500, so the hold starts on the sixth call at max(200, 100) = 200); a seventh call with 150 at t = 600 → 200. The same six heights at t = 0, 400, 800, 1200, 1600, 2000 never hold (at most 3 flips fall within 1000 ms): a seventh call with 150 at t = 2400 → 150.
  - `isHtmlRenderToolName`: true for the five forms; false for `"mcp__other__html_render"` and `"html_render_x"`.
  - `mediaResourceKey("s1", {kind:"html-render", renderId:"r1"})` → `'["s1","html-render","r1"]'`.
  - Capability producers (one test file each, run separately): desktop `publishBackendMedia` and mobile `setMedia` publish `htmlRenderSupported: true` when `SystemInfo.media.htmlRender` is true, `false` when absent; a reconnect to the **same origin** whose capability changes false → true publishes a new media value (the equality check includes the field).
- [x] **Step 2: Run** `bun test packages/shared/src/utils/html-render/html-render.test.ts` → fails (module missing).
- [x] **Step 3: Implement** the types, `reference.ts` and the capability field per the Interfaces block.
- [x] **Step 4: Run** the test → passes. `bun run typecheck` passes (the new union member must be handled in every `switch` over `SdkMediaResource["kind"]` in the repo; for now each new case throws or returns null with a `// Section 2` comment only where the backend handles it, and clients treat it as unavailable).
- [x] **Step 5: Commit** `feat(shared): html render types and reference helpers`.

### Task 1.2: Theme, bootstrap and protocol

**Owner-approved defaults (2026-12-20):** use Color.js only within HTML-render theme normalisation; preserve the existing shared parser. Unreadable or missing colour tokens use the corresponding token from Taskflow's default theme (`DEFAULT_THEME_ID`, resolved with `deriveTheme`). Composite a translucent page background over that default theme's opaque background; composite other translucent tokens over the resolved page background.

- [x] **Step 1: Write the failing tests:**
  - `htmlRenderThemeFromCssVariables({"--background":"#000000","--foreground":"#ffffff","--accent":"#111111", …all CssVariables keys…}, "dark")` → `variables["--background"] === "#000000"`, has every name in a **literal list written in the test** (copied from t3code's theme guide, not parsed from the constant), and `--accent` is no longer `#111111` (contrast push); `--accent-surface`, `--destructive-surface`, `--warning-surface` match the `mixColors` formulas, `--chart-6` is `#a3e635` (dark) / `#65a30d` (light), and `--code-background` keeps `--card` when `contrastRatio(card, background) >= 1.05` but lifts `mixColors(foreground, background, 0.06)` when flat (e.g. `#282828` card on `#282828` background with `#ebdbb2` foreground → `#343330`).
  - `HTML_RENDER_THEME_GUIDE` and `HTML_RENDER_LAYOUT_GUIDE` equal literal strings in the test, copied from t3code `htmlRender.ts:280-294` with only "T3" → "Taskflow" changed (so the guide text can't drift).
  - An `hsl(…)` and an `oklch(…)` input normalise to `#rrggbb`.
  - `injectHtmlRenderBootstrap`: inserts after `<head>`; with no `<head>` inserts after `<html>`; with a `<!-- <head> -->` comment and a `<script>"<head>"</script>` it never lands inside them; adds `<meta charset>` only when absent in the first 4 KB; output contains `id="taskflow-theme"` and both the dark `:root` block and `prefers-color-scheme: light`. Port t3code's injection cases from `htmlRender.test.ts`.
  - `readHtmlRenderLinkRequest`: accepts `https://x.y`, rejects `javascript:alert(1)` and `file:///etc/passwd`.
  - `readHtmlRenderImageRequest`: accepts `data:image/png;base64,…`; rejects `https://x.y/a.png`, `http://192.168.1.2/a.png`, `data:;base64,…`, `data:application/octet-stream;base64,…` and `data:text/html,…`.
  - `readHtmlRenderEscape({jsonrpc:"2.0", method:"taskflow/notifications/keydown", params:{key:"Escape", code:"Escape"}})` → true; without `code` → false; any other key → false.
  - `htmlRenderThemeMessage(theme)` has `method: "ui/notifications/host-context-changed"` and carries every variable.
  - The generated bootstrap asset contains `"taskflow-theme"` and no `t3-` string.
- [x] **Step 2: Run** → fails.
- [x] **Step 3: Port** `bootstrap.js`, `base.css`, `escape.js`, `scroll-into-view.js`, `open-image.js`, `native-open-image.js` into `assets/`, apply the key and method renames above, write `scripts/generate-html-render.ts`, run `bun run html-render:generate`, and implement `theme.ts`, `bootstrap.ts`, `protocol.ts`.
- [x] **Step 4: Run** the tests → pass; `bun run html-render:generate --check` → exit 0.
- [x] **Step 5: Commit** `feat(shared): html render page assets, theme mapping and bridge protocol`.

### Task 1.3: URL recovery

- [x] **Step 1: Write the failing tests:** `media-url-cache.test.ts`: `mintFresh` and `whenReady` results carry the ready state's `expiresAt`. `recover-url.test.ts` (a fake cache): `current` null → `attempt 0` with the minted URL; a new URL → replaced, `attempt` unchanged; the same URL → kept, `attempt + 1`, new `expiresAt`; a rejection → rejects.
- [x] **Step 2: Run** → fails.
- [x] **Step 3: Implement** `expiresAt`, `recover-url.ts` and the core export; update the listed tests and fakes.
- [x] **Step 4: Run** the session-ui file and both mobile files, one per `bun test` run → pass; `bun run typecheck` → passes.
- [x] **Step 5: Commit** `feat(session-ui): media URL expiry on minted URLs and html render URL recovery`.

## Done when

Tests pass, `bun run typecheck` and lint (the config copy in `handoff.md`) pass, the generator check is clean, and `handoff.md` lists anything the next sections must know (e.g. which switches got a placeholder case).
