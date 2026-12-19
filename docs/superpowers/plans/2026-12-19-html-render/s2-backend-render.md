# Section 2: Backend render store, publish and serving

**Implementer:** Neon. **Review:** Sol (Mode A).

t3code sources: `apps/server/src/htmlRender/HtmlRender.ts` (`readPageFile` :597-655, `prepare` :666-673, `rejectViewportHeight` :127-195, `inlineLocalImages` :269-512, `publish` :675-735), the html parts of `apps/server/src/mcp/McpProviderSessions.ts` (`recordHtmlRender` / `takeHtmlRender`, :24-44, 185-225, 384-428), `apps/server/src/http.ts:135-175, 342-355` (headers, fullscreen escape), tests `apps/server/src/htmlRender/HtmlRender.test.ts`. Measurement (`measure`) is Section 4: publish stores no `heights` yet.

## Files

- Modify `packages/backend/src/services/media/media-store.ts`: `MediaArea` gains `"html"` (and `AREAS`); `FILE_NAME` accepts `html`. The startup ledger scan, budgets, session removal and orphan sweep then cover it unchanged.
- Create `packages/backend/src/services/html-render/`:
  - `page-source.ts`: `readPageFile`.
  - `viewport-units.ts`: `rejectViewportHeight`.
  - `inline-images.ts`: `inlineLocalImages`.
  - `render-ledger.ts`: `createHtmlRenderLedger`.
  - `html-render-service.ts`: `createHtmlRenderService` (`publish` now; Section 4 adds `preview` and measurement).
  - `errors.ts`: `HtmlRenderError`.
  - `__tests__/` for each.
- Modify `packages/backend/src/services/media/media-access.ts`: `storeEntry` handles `{ kind: "html-render" }` (area `html`, file `<renderId>.html`, mime `text/html`, display name `<renderId>.html`). Render mints skip `isSendableImageMime`. Their `exp` rounds **up** to the next 30-minute boundary after `now + MEDIA_LIMITS.urlTtlMs`, and claims carry no per-mint randomness, so re-minting within a bucket returns the same URL.
- Modify `packages/backend/src/api/routes/media-routes.ts`: `text/html` gets `Content-Type: text/html; charset=utf-8` and `Content-Security-Policy: sandbox allow-scripts allow-forms allow-popups allow-downloads`. With `?fullscreen` (`HTML_RENDER_FULLSCREEN_PARAM`) on a `text/html` response, the body is the file followed by `HTML_RENDER_ESCAPE_SCRIPT` (no `Content-Length` from the file size; recompute or stream). `download=true` on a render keeps today's download headers.
- Modify `packages/backend/src/handlers/system.ts`: `media: { version: 1, attachments: true, htmlRender: true }` (the system test's fixture too).
- Modify `packages/backend/src/services/task-store.ts` (`buildBoundedItemMetadataCheckpoint`, `case "tool_call"`): keep `htmlRender` when `readHtmlRenderReference` accepts it.
- Modify `packages/backend/src/index.ts`: build one `htmlRenderService` next to `mediaAccess` (same `forbiddenRoots`, same `mediaStore`) and export nothing new from it; Section 3 wires it into the MCP route and driver context.

## Interfaces

**Consumes:** Section 1's constants, `SdkHtmlRender`, `HtmlRenderTheme`, `injectHtmlRenderBootstrap`, `clampHtmlRenderHeight`, `readHtmlRenderReference`; TSK-20's `MediaStore` (`reserve`, `path`, commit/abort as `tool-images.ts` uses them).

**Produces:**

```ts
// errors.ts
export type HtmlRenderErrorCode = "invalid_request" | "not_found" | "too_large" | "images_missing" | "unavailable";
export class HtmlRenderError extends Error {
    constructor(readonly code: HtmlRenderErrorCode, message: string, readonly missingImages?: string[]);
}

// page-source.ts
export function readPageFile(path: string, forbiddenRoots: readonly string[]): Promise<string>;
// absolute path only; realpath; .html/.htm; outside forbiddenRoots; opened O_NOFOLLOW; nlink === 1;
// ≤ HTML_RENDER_MAX_PAGE_BYTES; starts with <!doctype html or <html (after BOM/whitespace, case-insensitive).
// Any failure → HtmlRenderError ("not_found" for missing/forbidden, "too_large", "invalid_request").

// viewport-units.ts
export function rejectViewportHeight(html: string): void;   // t3code :127-195; throws "invalid_request"

// inline-images.ts
export function inlineLocalImages(
    html: string,
    opts: { forbiddenRoots: readonly string[]; pageBytesBudget: number },
): Promise<{ html: string; missing: string[] }>;            // t3code :269-512 (matching, decoding, magic bytes, bounds)

// render-ledger.ts
export interface HtmlRenderLedger {
    record(sessionId: string, render: SdkHtmlRender): void;            // ≤ 64 per session, oldest dropped
    take(sessionId: string, toolOutput: string | undefined): SdkHtmlRender | null;
    // 1. If toolOutput parses as JSON (or contains a JSON object) with htmlRender.renderId recorded
    //    for this session and not yet taken → that entry. 2. Else the oldest untaken entry.
    // A taken entry is never returned again.
    forget(sessionId: string): void;                                   // on session end/delete
}
export function createHtmlRenderLedger(): HtmlRenderLedger;

// html-render-service.ts
export interface HtmlRenderPublishInput { html?: string; path?: string; title: string; height: number }
export interface HtmlRenderService {
    publish(sessionId: string, input: HtmlRenderPublishInput): Promise<SdkHtmlRender>;
    readonly ledger: HtmlRenderLedger;
}
export function createHtmlRenderService(deps: {
    store: MediaStore;
    forbiddenRoots: readonly string[];
    baselineTheme: () => { dark: HtmlRenderTheme; light: HtmlRenderTheme };
}): HtmlRenderService;
```

`publish`: exactly one of `html` / `path` (else `invalid_request`); `html` 1–512,000 characters; title 1–200 after trim; then read → `rejectViewportHeight` → `injectHtmlRenderBootstrap(html, baselineTheme())` → `inlineLocalImages` (missing → `images_missing` with the list) → reserve bytes in the store (over budget → `unavailable`, "Media storage is full") → write `html/<renderId>.html` (`renderId` = `crypto.randomUUID()` lowercased) → `ledger.record` → return `{ renderId, title, height: clampHtmlRenderHeight(height) }`. Any failure after the reservation aborts it and removes the file.

`baselineTheme` in `index.ts`: `htmlRenderThemeFromCssVariables(deriveTheme(<the backend's default dark and light theme records>).css, …)`. Use the theme records the backend already knows (`packages/shared/src/themes`); if no default light/dark pair exists, use the first built-in dark and light records and say so in `handoff.md`.

## Tasks

### Task 2.1: Page source, viewport rule, image inlining

- [ ] **Step 1: Write failing tests** in `services/html-render/__tests__/page-source.test.ts`, `viewport-units.test.ts`, `inline-images.test.ts`, porting t3code's cases from `HtmlRender.test.ts`:
  - `readPageFile`: a `.html` file in a temp dir → its text; a `.txt` → `invalid_request`; a symlink to an `.html` file → rejected; a hard-linked file (`nlink 2`) → rejected; a file under a forbidden root → `not_found`; a 25 MiB + 1 byte file → `too_large`; `"  <!DOCTYPE html>"` accepted, `"<div>"` rejected; a path with a space works.
  - `rejectViewportHeight`: throws for `height: 100vh` in a `<style>`, a `style="min-height:50dvh"` attribute and `el.style.height = "100svh"` in a script; does not throw for `100vw` or `"vh"` inside text content.
  - `inlineLocalImages`: `<img src="/tmp/x/a.png">` (a real PNG) → `data:image/png;base64,…`; `url('/tmp/x/a.png')` and `file:///tmp/x/a.png` too; `alt="/tmp/x/a.png"` untouched; a `.png` holding text → listed in `missing`; a missing file → in `missing`; an image under a forbidden root → in `missing`; a path with `%20` resolves the decoded name.
- [ ] **Step 2: Run** `bun test packages/backend/src/services/html-render/__tests__/` → fails.
- [ ] **Step 3: Implement** the three modules per the Interfaces block, porting t3code's logic. File opens reuse `openMediaFile`'s approach (`services/media/open-media-file.ts`) where it fits rather than duplicating it.
- [ ] **Step 4: Run** → passes.
- [ ] **Step 5: Commit** `feat(backend): html render page source, viewport rule and image inlining`.

### Task 2.2: Ledger, publish, store area

- [ ] **Step 1: Write failing tests:**
  - `render-ledger.test.ts`: record r1, r2; `take(s, '{"htmlRender":{"renderId":"r2"}}')` → r2; `take(s, undefined)` → r1; `take(s, undefined)` → null; an output naming r1 after r1 was taken → null (never twice); another session's ids are never returned; the 65th record drops the oldest.
  - `html-render-service.test.ts` (a temp `MediaStore`): publish `{html:"<!doctype html><p>hi</p>", title:"T", height:5000}` → `height 2000`, a file `html/<renderId>.html` containing `taskflow-theme` and `<p>hi</p>`, ledger has it; both `html` and `path` → `invalid_request`; title `"   "` → `invalid_request`; missing image → `images_missing` with the path and no file left behind; a store over budget → `unavailable`, no file.
  - `media-store` test: a name `abc-1.html` in area `html` is accepted; `x.htm` is not.
- [ ] **Step 2: Run** → fails.
- [ ] **Step 3: Implement** `render-ledger.ts`, `html-render-service.ts`, the store change, and build the service in `index.ts`.
- [ ] **Step 4: Run** → passes.
- [ ] **Step 5: Commit** `feat(backend): html render publish into the media store, with a per-session ledger`.

### Task 2.3: Minting, serving, capability, compaction

- [ ] **Step 1: Write failing tests:**
  - `media-access` test: minting `{kind:"html-render", renderId}` for a published render → URL ending `/<renderId>.html`; two mints 1 s apart → identical URL; an unknown renderId → "Media not-found"; another session's renderId → not-found.
  - `media-routes` test: GET the minted URL → 200, `text/html; charset=utf-8`, CSP exactly `sandbox allow-scripts allow-forms allow-popups allow-downloads`, `nosniff`; with `?fullscreen` the body ends with `HTML_RENDER_ESCAPE_SCRIPT`; a PNG's headers are unchanged.
  - `system.test.ts`: `media.htmlRender === true`.
  - `task-store` compaction test: a `tool_call` with a valid `htmlRender` keeps it through `buildBoundedItemMetadataCheckpoint`; one with `renderId: "../x"` drops it.
- [ ] **Step 2: Run** → fails.
- [ ] **Step 3: Implement** the media-access, route, system and task-store changes.
- [ ] **Step 4: Run** the backend tests for touched files → pass; `bun run typecheck` → pass.
- [ ] **Step 5: Commit** `feat(backend): serve html renders through signed media URLs`.

## Done when

All tests above pass, typecheck and lint pass, and `handoff.md` records: the `baselineTheme` source, the exact render URL lifetime, and the `index.ts` variable name of the service.
