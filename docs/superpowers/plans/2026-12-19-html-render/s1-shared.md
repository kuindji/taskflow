# Section 1: Shared contracts and page assets

**Implementer:** Neon. **Review:** Sol (Mode A, see `chain.md`).

t3code sources (relative to a clone at `6e8a3394`): `packages/shared/src/htmlRender.ts` (614 lines), `packages/shared/src/htmlRender/{bootstrap.js,base.css,escape.js,scrollIntoView.js,openImage.js,nativeOpenImage.js,protocol.ts}`, `scripts/generate-html-render.ts`, tests `packages/shared/src/htmlRender.test.ts`. **Not ported:** `shortcuts.js`, `filePreviewScroll.js`, the `t3/notifications/shortcuts` message, `htmlRenderFileName`, `FILE_PREVIEW_*`, `readHtmlRenderKeyDown`'s shortcut forwarding (only Escape is forwarded), and `htmlRenderReferencesEqual` unless a later section imports it.

## Files

- Create `packages/shared/src/types/html-render.ts`: `SdkHtmlRender`, `HtmlRenderTheme`, `HtmlRenderFonts` (as in the index's Shared Interfaces, plus `HtmlRenderFonts { sans: string; mono: string }`).
- Modify `packages/shared/src/types/media.ts`: `SdkMediaResource` gains `{ kind: "html-render"; renderId: string }`; `mediaResourceKey` gains its case (`[sessionId, kind, renderId]`).
- Modify `packages/shared/src/types/sdk.ts`: `SdkToolCallItem.htmlRender?: SdkHtmlRender` (doc comment: set by the backend when an `html_render` call completes).
- Modify `packages/shared/src/types/system.ts`: `media?: { version: 1; attachments: boolean; htmlRender?: boolean }`.
- Create `packages/shared/src/utils/html-render/` with:
  - `constants.ts`: the constants below.
  - `reference.ts`: `clampHtmlRenderHeight`, `readHtmlRenderReference`, `htmlRenderFrameHeight`, `createHtmlRenderHeightFollower`, `isHtmlRenderToolName`, `isHtmlPreviewToolName`.
  - `theme.ts`: `htmlRenderTheme` (t3code's contrast push included), `htmlRenderThemeFromCssVariables`, `htmlRenderThemeFragment`, `htmlRenderThemeMessage`, `HTML_RENDER_DEFAULT_FONTS`, `HTML_RENDER_MEASURE_FONTS`.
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
export const HTML_RENDER_THEME_GUIDE: string;   // t3code htmlRender.ts:280-286, verbatim
export const HTML_RENDER_LAYOUT_GUIDE: string;  // t3code htmlRender.ts:288-294, "T3 adds" → "Taskflow adds"

// reference.ts
export function clampHtmlRenderHeight(height: number): number;            // round, clamp 80–2000
export function readHtmlRenderReference(value: unknown): SdkHtmlRender | null;
// renderId must match /^[a-z0-9-]{1,64}$/; title trimmed, "HTML" if empty, cut to 200;
// height clamped; heights: only finite positive pairs, sorted by width, dropped entirely if > 24.
export function htmlRenderFrameHeight(render: SdkHtmlRender, width: number, contentHeight?: number): number;
// t3code htmlRender.ts:120-135: live contentHeight wins (clamped 80–20000); else the measured
// height of the narrowest measured width ≥ width (the taller neighbour), capped by render.height
// when measured; else render.height.
export function createHtmlRenderHeightFollower(): (height: number, now: number) => number;
// t3code htmlRenderHeightFollower: after 4 direction flips within 1000 ms, hold the taller of
// the last two heights for the rest of the frame's life. `now` is injected for tests.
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
// --success(+-foreground), --info(+-foreground), --border, --ring, --chart-1..--chart-5 from the
// theme, --chart-6 and the -surface / --code-background values derived as t3code derives them,
// --radius "0.625rem", --font-sans/--font-mono from fonts. Colours normalised to #rrggbb.
// Then t3code's 3:1 contrast push for --accent and --chart-1 against --background.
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
export function readHtmlRenderEscape(data: unknown): boolean;
export function htmlRenderResult(id: string | number): object;
export const HTML_RENDER_ESCAPE_SCRIPT: string;          // "<script>…escape.js…</script>"
export const HTML_RENDER_NATIVE_OPEN_IMAGE_SCRIPT: string;
export const HTML_RENDER_CONTAIN_SCROLL_FRAGMENT: string; // "&contain-scroll"
```

The page-side fragment keys change from t3code's `t3-theme` / `t3-contain-scroll` to `theme` / `contain-scroll`; `bootstrap.js` and `scroll-into-view.js` read the new keys. The message method names (`ui/notifications/size-changed`, `ui/open-link`, `ui/notifications/host-context-changed`) stay as t3code has them; `t3/notifications/open-image` and `t3/notifications/keydown` become `taskflow/notifications/open-image` and `taskflow/notifications/keydown`.

## Tasks

### Task 1.1: Types and the reference helpers

- [ ] **Step 1: Write the failing tests** in `html-render.test.ts`:
  - `clampHtmlRenderHeight`: `10 → 80`, `5000 → 2000`, `333.6 → 334`.
  - `readHtmlRenderReference`: accepts `{renderId:"abc-1", title:"  Chart ", height:400}` → title `"Chart"`; rejects `renderId:"../x"` and `"A"` (uppercase); title `""` → `"HTML"`; 25 `heights` pairs → `heights` undefined; `[[640,300],[320,500]]` → sorted `[[320,500],[640,300]]`.
  - `htmlRenderFrameHeight`: `{height:400}` at width 500 → 400; `{height:400, heights:[[320,900],[640,300]]}` at width 500 → 300 (narrowest measured ≥ 500 is 640); at width 300 → 400 (900 capped by 400); with `contentHeight: 50000` → 20000.
  - `createHtmlRenderHeightFollower`: heights 100, 200, 100, 200, 100 at t = 0, 100, 200, 300, 400 → the fifth call returns 200 and every later call returns 200.
  - `isHtmlRenderToolName`: true for the five forms; false for `"mcp__other__html_render"` and `"html_render_x"`.
  - `mediaResourceKey("s1", {kind:"html-render", renderId:"r1"})` → `'["s1","html-render","r1"]'`.
- [ ] **Step 2: Run** `bun test packages/shared/src/utils/html-render/html-render.test.ts` → fails (module missing).
- [ ] **Step 3: Implement** the types and `reference.ts` per the Interfaces block.
- [ ] **Step 4: Run** the test → passes. `bun run typecheck` passes (the new union member must be handled in every `switch` over `SdkMediaResource["kind"]` in the repo; for now each new case throws or returns null with a `// Section 2` comment only where the backend handles it, and clients treat it as unavailable).
- [ ] **Step 5: Commit** `feat(shared): html render types and reference helpers`.

### Task 1.2: Theme, bootstrap and protocol

- [ ] **Step 1: Write the failing tests:**
  - `htmlRenderThemeFromCssVariables({"--background":"#000000","--foreground":"#ffffff","--accent":"#111111", …all CssVariables keys…}, "dark")` → `variables["--background"] === "#000000"`, has every name listed in `HTML_RENDER_THEME_GUIDE` (parse the guide's list in the test), and `--accent` is no longer `#111111` (contrast push).
  - An `hsl(…)` and an `oklch(…)` input normalise to `#rrggbb`.
  - `injectHtmlRenderBootstrap`: inserts after `<head>`; with no `<head>` inserts after `<html>`; with a `<!-- <head> -->` comment and a `<script>"<head>"</script>` it never lands inside them; adds `<meta charset>` only when absent in the first 4 KB; output contains `id="taskflow-theme"` and both the dark `:root` block and `prefers-color-scheme: light`. Port t3code's injection cases from `htmlRender.test.ts`.
  - `readHtmlRenderLinkRequest`: accepts `https://x.y`, rejects `javascript:alert(1)` and `file:///etc/passwd`.
  - `readHtmlRenderEscape({jsonrpc:"2.0", method:"taskflow/notifications/keydown", params:{key:"Escape"}})` → true; any other key → false.
  - `htmlRenderThemeMessage(theme)` has `method: "ui/notifications/host-context-changed"` and carries every variable.
- [ ] **Step 2: Run** → fails.
- [ ] **Step 3: Port** `bootstrap.js`, `base.css`, `escape.js`, `scroll-into-view.js`, `open-image.js`, `native-open-image.js` into `assets/`, apply the key and method renames above, write `scripts/generate-html-render.ts`, run `bun run html-render:generate`, and implement `theme.ts`, `bootstrap.ts`, `protocol.ts`.
- [ ] **Step 4: Run** the tests → pass; `bun run html-render:generate --check` → exit 0.
- [ ] **Step 5: Commit** `feat(shared): html render page assets, theme mapping and bridge protocol`.

## Done when

Tests pass, `bun run typecheck` and `bun run lint` pass, the generator check is clean, and `handoff.md` lists anything the next sections must know (e.g. which switches got a placeholder case).
