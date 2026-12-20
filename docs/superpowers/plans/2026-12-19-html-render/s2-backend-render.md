# Section 2: Backend render store, publish and serving

**Implementer:** Neon. **Review:** Sol (Mode A).

t3code sources: `apps/server/src/htmlRender/HtmlRender.ts` (`readPageFile` :597-655, `prepare` :666-673, `rejectViewportHeight` :127-195, `inlineLocalImages` :269-512, `publish` :675-735), the html parts of `packages/provider-core/src/server/McpProviderSessions.ts` (`KeptHtmlRender` :36-44, `matchingPageIndex` :185-224, `recordHtmlRender` / `takeHtmlRender` :384-428), the ACP completion rules `packages/provider-acp/src/server/adapter.ts:7228-7277`, `apps/server/src/http.ts:135-175, 342-355` (headers, fullscreen escape), tests `apps/server/src/htmlRender/HtmlRender.test.ts`. Measurement (`measure`) is Section 4: publish stores no `heights` yet.

## Files

- Modify `packages/backend/src/services/media/media-store.ts`: `MediaArea` gains `"html"` (and `AREAS`); `FILE_NAME` accepts `html` (it already accepts the `.part` staging suffix). The startup ledger scan, budgets, session removal and orphan sweep then cover it unchanged.
- Modify `packages/backend/src/services/media/open-media-file.ts`: `OpenedMedia` gains `nlink: number` (from the same `fstat`).
- Create `packages/backend/src/services/media/path-rules.ts`: move `isHomePath` and `isRefusedWindowsPath` out of `media-access.ts` (`:169-184`) unchanged; `media-access.ts` imports them.
- Create `packages/backend/src/services/html-render/`:
  - `local-file.ts`: `readLocalFile` (the one bounded reader for pages and images).
  - `page-source.ts`: `readPageFile`.
  - `viewport-units.ts`: `rejectViewportHeight`.
  - `inline-images.ts`: `inlineLocalImages`.
  - `render-ledger.ts`: `createHtmlRenderLedger`.
  - `tool-render.ts`: `resolveToolHtmlRender` (the decision Section 3's drivers share).
  - `html-render-service.ts`: `createHtmlRenderService` (`publish` now; Section 4 adds `preview` and measurement).
  - `errors.ts`: `HtmlRenderError`.
  - `baseline-theme.ts`: `htmlRenderBaselineTheme(fonts: HtmlRenderFonts = HTML_RENDER_DEFAULT_FONTS): { dark: HtmlRenderTheme; light: HtmlRenderTheme }` (see `baselineTheme` below), with a test that both have every guide variable.
  - `__tests__/` for each.
- Modify `packages/backend/src/handlers/session.ts` `parseMediaResource` (~:59-77): a `"html-render"` case accepting `renderId` matching `/^[a-z0-9-]{1,64}$/`, else null.
- Modify `packages/backend/src/services/media/media-access.ts`:
  - `StoreArea` (`:97`) gains `"html"`; `isClaimsSource` (`:139-153`) admits `area === "html"`.
  - `storeEntry` handles `{ kind: "html-render" }` (area `html`, file `<renderId>.html`, mime `text/html`, display name `<renderId>.html`); not-found when the file is absent from this session's store. Render mints skip `isSendableImageMime`.
  - Render mints' `exp` is the first 30-minute boundary strictly after `now + (deps.urlTtlMs ?? MEDIA_LIMITS.urlTtlMs)` (`(Math.floor(t / 1_800_000) + 1) * 1_800_000`, so a `t` on a boundary and `t + 1 s` share a bucket; t3code's `Math.ceil` splits them), and their claims carry no per-mint randomness, so re-minting within a bucket returns the same URL.
- Modify `packages/backend/src/api/routes/media-routes.ts` (`mediaResponse`, ~:184-227):
  - `text/html` gets `Content-Type: text/html; charset=utf-8` and `Content-Security-Policy: HTML_RENDER_PAGE_CSP`, with the existing `nosniff` and private caching.
  - **Fullscreen branch:** `?fullscreen` (`HTML_RENDER_FULLSCREEN_PARAM`) on a `text/html` response that is not a download: status 200; no `ETag`, no `Last-Modified`, `Range` and conditional headers ignored (no 206/304/416); `Content-Length` = file size + `Buffer.byteLength(HTML_RENDER_ESCAPE_SCRIPT)`; the body streams the **same verified fd** (`fdStream`) and then the script bytes; the fd is closed and the stream slot freed (`finish()`) on completion, cancel and error. `HEAD` sends the same headers and no body (and calls `finish()`).
  - `download=true` on a render keeps today's download headers.
- Modify `packages/backend/src/handlers/system.ts`: `media: { version: 1, attachments: true, htmlRender: true }` (the system test's fixture too).
- Modify `packages/backend/src/services/task-store.ts` (`TaskStore.compactSdkLogBuffer` → its inner `buildBoundedItemMetadataCheckpoint`, `case "tool_call"` ~:1269-1284): keep `htmlRender` when `readHtmlRenderReference` accepts it.

## Interfaces

**Consumes:** Section 1's constants (incl. `HTML_RENDER_PAGE_CSP`), `SdkHtmlRender`, `HtmlRenderTheme`, `injectHtmlRenderBootstrap`, `clampHtmlRenderHeight`, `readHtmlRenderReference`, `isHtmlRenderToolName`; TSK-20's `MediaStore` (`reserve` → `Reservation { openWriter, commit, release, signal }`, `path`, `remove`), `openMediaFile`, the `saveToolImage` write sequence (`tool-images.ts:151-179`).

**Produces:**

```ts
// errors.ts
export type HtmlRenderErrorCode = "invalid_request" | "not_found" | "too_large" | "images_missing" | "unavailable";
export class HtmlRenderError extends Error {
    constructor(readonly code: HtmlRenderErrorCode, message: string, readonly missingImages?: string[]);
}

// local-file.ts
export type LocalFileRefusal = "not_found" | "too_large" | "not_regular";
export function readLocalFile(
    path: string,
    opts: { forbiddenRoots: readonly string[]; maxBytes: number },
): Promise<{ ok: true; canonical: string; bytes: Uint8Array } | { ok: false; reason: LocalFileRefusal }>;
// In order: absolute path, not isHomePath / isRefusedWindowsPath (before any filesystem call);
// realpath (a symlink is followed; every later rule applies to the resolved target); outside
// forbiddenRoots; openMediaFile(canonical, { canonical }, forbiddenRoots) (O_NOFOLLOW + identity
// re-check); regular file; nlink === 1 (else "not_regular"); size ≤ maxBytes (else "too_large");
// read exactly `size` bytes from the fd; close on every path. Missing/forbidden → "not_found".

// page-source.ts
export function readPageFile(path: string, forbiddenRoots: readonly string[]): Promise<string>;
// readLocalFile(path, { maxBytes: HTML_RENDER_MAX_PAGE_BYTES }); the canonical path must end in
// .html/.htm; UTF-8 text must start with <!doctype html or <html (after BOM/whitespace,
// case-insensitive). Errors → HtmlRenderError: "not_found" (missing/forbidden), "too_large",
// "invalid_request" (extension, not a document, hard link).

// viewport-units.ts
export function rejectViewportHeight(html: string): void;   // t3code :127-195; throws "invalid_request"

// inline-images.ts
export function inlineLocalImages(
    html: string,
    opts: { forbiddenRoots: readonly string[]; pageBytesBudget: number },
): Promise<{ html: string; missing: string[] }>;
// t3code :269-512 for matching (src/srcset/url()/file:// forms, %-decoding, candidate paths) and
// the magic-byte check, but every read goes through readLocalFile with
// maxBytes HTML_RENDER_MAX_IMAGE_BYTES. Missing, forbidden, hard-linked or non-image → `missing`.
// An image over 10 MiB → HtmlRenderError("too_large"). The page growing past pageBytesBudget →
// HtmlRenderError("too_large").

// render-ledger.ts
export interface HtmlRenderSource { html: string; path?: string; title: string; height: number; snapshotHash: string }
// html = the page text as received or read, before preparation; title/height as the agent sent them.
// snapshotHash = SHA-256 of the exact prepared bytes stored by publish (owner-approved, 2026-12-20).
export interface HtmlRenderTakeQuery { reportedRenderId?: string; input?: unknown }
export interface HtmlRenderLedger {
    record(sessionId: string, source: HtmlRenderSource, render: SdkHtmlRender): void; // ≤ 64 per session, oldest dropped
    take(sessionId: string, query: HtmlRenderTakeQuery): SdkHtmlRender | null;
    // t3code takeHtmlRender: reportedRenderId given → the untaken entry with that id, else null
    // (no input matching). Else port matchingPageIndex on `input` (the call's raw arguments):
    // both path and html → null; path → the untaken entries with the same path, title and height
    // (height may arrive as a numeric string): one → it; several with the same snapshotHash →
    // the oldest; several with different content → null (deviation from t3code, which assumes
    // publish-order completion: an ambiguous match shows a plain tool row, never a wrong page);
    // html → path-less entries with the same title and
    // height whose html hash matches, or whose independently copied 8,000-character tail ends with the input's
    // tail after Antigravity's "[Earlier output truncated]\n\n" marker; several matches with the
    // same snapshotHash → the oldest; several different snapshot hashes → null. A taken entry is removed, and
    // its renderId is remembered as taken (≤ 256 per session) so it is never returned again.
    forget(sessionId: string): void;                                   // on session end/delete
}
export function createHtmlRenderLedger(): HtmlRenderLedger;

// tool-render.ts
export function resolveToolHtmlRender(
    take: (query: HtmlRenderTakeQuery) => SdkHtmlRender | null,       // the ledger bound to the session
    call: {
        toolName: string;
        status: SdkItemStatus;
        isError: boolean;
        input: unknown;                 // the raw arguments object, never the capped inputJson
        output: string | undefined;
        previous?: { status: SdkItemStatus; htmlRender?: SdkHtmlRender };
    },
): SdkHtmlRender | undefined;
// t3code ACP adapter.ts:7228-7277, made driver-neutral:
// 1. !isHtmlRenderToolName(toolName) → undefined.
// 2. previous?.htmlRender → return it; never look up again (a repeated completion must not take a
//    sibling's entry).
// 3. completed && !isError: reported = readHtmlRenderReference(htmlRender of the first JSON object
//    in output). reported → take({ reportedRenderId }) ?? undefined (an id the ledger doesn't hold,
//    or one another item already took, shows a plain tool row). No reported →
//    take({ input }) ?? undefined.
// 4. failed or isError, and previous is not already completed/failed: when a valid reported
//    render ID is present, take({ reportedRenderId }) and discard it. Without a reported ID,
//    do not take anything (input matching could consume a successful sibling). Return undefined.
//    Owner-approved amendment, 2026-12-20.
// 5. running → undefined.

// html-render-service.ts
export interface HtmlRenderPublishInput { html?: string; path?: string; title: string; height: number }
export interface HtmlRenderService {
    publish(sessionId: string, input: HtmlRenderPublishInput): Promise<SdkHtmlRender>;
    readonly ledger: HtmlRenderLedger;
}
export function createHtmlRenderService(deps: {
    store: MediaStore;
    forbiddenRoots: readonly string[];
    baselineTheme: (fonts?: HtmlRenderFonts) => { dark: HtmlRenderTheme; light: HtmlRenderTheme };
}): HtmlRenderService;
```

`publish`:
1. Exactly one of `html` / `path` (else `invalid_request`); `html` 1–512,000 characters; title 1–200 after trim.
2. Read (`readPageFile` for `path`) → `rejectViewportHeight` → `injectHtmlRenderBootstrap(html, baselineTheme())` → `inlineLocalImages` (missing → `images_missing` with the list).
3. Write, following `saveToolImage` (`tool-images.ts:151-179`): `renderId` = `crypto.randomUUID()` lowercased; `store.reserve(sessionId, bytes)` (null → `unavailable`, "Media storage is full"); `reservation.openWriter()` (null → `release()`, `unavailable`); create the `html` dir (`0o700`); write `<renderId>.html.part` (`0o600`, or the `.part` name `FILE_NAME` accepts), rename to `<renderId>.html`; `reservation.commit()` false → remove the final file, `unavailable`. On any throw: remove the `.part`, `release()`. Always end the writer.
4. Only after a successful `commit()`: `ledger.record(sessionId, { html: <source text>, path, title, height, snapshotHash: <SHA-256 of prepared bytes> }, render)` and return `render = { renderId, title: <trimmed>, height: clampHtmlRenderHeight(height) }`.

`baselineTheme` comes from `services/html-render/baseline-theme.ts` `htmlRenderBaselineTheme()` (Section 3 passes it when it builds the service in `index.ts`): `htmlRenderThemeFromCssVariables(deriveTheme(<the backend's default dark and light theme records>).css, <"dark" | "light">, fonts)`. Use the theme records the backend already knows (`packages/shared/src/themes`); if no default light/dark pair exists, use the first built-in dark and light records and say so in `handoff.md`.

## Tasks

### Task 2.1: Local file reader, page source, viewport rule, image inlining

- [x] **Step 1: Write failing tests** in `services/html-render/__tests__/local-file.test.ts`, `page-source.test.ts`, `viewport-units.test.ts`, `inline-images.test.ts`, porting t3code's cases from `HtmlRender.test.ts`:
  - `readLocalFile`: a regular file → its bytes; a symlink to a regular file → the target's bytes and canonical path; a hard-linked file (`nlink 2`) → `not_regular`; a file under a forbidden root (directly and through a symlink) → `not_found`; `~/x`, `\\\\host\\share\\x` and `C:x` → `not_found` without touching the filesystem; exactly `maxBytes` → ok, `maxBytes + 1` → `too_large`.
  - `readPageFile`: a `.html` file in a temp dir → its text; a `.txt` → `invalid_request`; a symlink named `x.html` pointing at `y.txt` → `invalid_request`; a symlink to an `.html` file → accepted; a hard link → rejected; exactly 25 MiB → accepted, 25 MiB + 1 byte → `too_large`; `"  <!DOCTYPE html>"` accepted, `"<div>"` rejected; a path with a space works.
  - `rejectViewportHeight`: throws for `height: 100vh` in a `<style>`, a `style="min-height:50dvh"` attribute and `el.style.height = "100svh"` in a script; does not throw for `100vw` or `"vh"` inside text content.
  - `inlineLocalImages`: `<img src="/tmp/x/a.png">` (a real PNG) → `data:image/png;base64,…`; `url('/tmp/x/a.png')` and `file:///tmp/x/a.png` too; `alt="/tmp/x/a.png"` untouched; a `.png` holding text → in `missing`; a missing file → in `missing`; an image under a forbidden root → in `missing`; a hard-linked image → in `missing`; a symlinked image → inlined (the target passes); a path with `%20` resolves the decoded name; a 10 MiB + 1 byte image → `too_large`.
- [x] **Step 2: Run** each file with `bun test <file>` → fails.
- [x] **Step 3: Implement** `path-rules.ts` (move), `OpenedMedia.nlink`, and the four modules per the Interfaces block.
- [x] **Step 4: Run** → passes; the existing `media-access` and `open-media-file` tests still pass.
- [x] **Step 5: Commit** `feat(backend): html render local file reader, page source, viewport rule and image inlining`.

### Task 2.2: Ledger, render decision, publish, store area

- [x] **Step 1: Write failing tests:**
  - `render-ledger.test.ts`: record r1 (html A), r2 (html B); `take(s, {reportedRenderId:"r2"})` → r2; `take(s, {reportedRenderId:"r9"})` → null and r1 is still there; `take(s, {input:{html:B, title, height}})` after r2 was taken → null; `take(s, {input:{html:A, title, height:String(height)}})` → r1; two records of the same html → taken oldest first; two different pages with the same title and height and an input matching neither → null; a path record matches `{path, title, height}` only; two records of the **same path** with different content and the same title/height → `take({input:{path,…}})` is null and both stay recorded (each still resolves by its reported id); two records of the same path with identical content → oldest first; `{path, html}` → null; an Antigravity-truncated input (`"[Earlier output truncated]\n\n" + last 500 chars of A`) → r1; another session's ids are never returned; the 65th record drops the oldest.
  - `tool-render.test.ts` (**Review Focus 2**): two renders r1 (html A), r2 (html B); the completion for B arrives first with output `"done"` (no JSON) and its input → r2, then A's → r1; a completion whose output names r1 → r1; a repeated completion of an item whose `previous.htmlRender` is r1 → r1 with no ledger call (assert via a spy `take`), while r2 stays untaken; a failed call with a reported ID drains only that entry and returns undefined; a failed call without an ID never looks up or consumes an input match; a failed call whose previous status was already `failed` takes nothing; a non-render tool never calls `take`; an output naming an unknown but valid renderId → undefined, and no other entry is taken; item A takes r1 by its reported id, then a different item B whose output reports r1 → undefined.
  - `html-render-service.test.ts` (a temp `MediaStore`): inline `html` of exactly 512,000 characters → accepted, 512,001 → `invalid_request`; a page whose inlined images push the prepared bytes past 25 MiB (each image under 10 MiB) → `too_large`, no file; publish `{html:"<!doctype html><p>hi</p>", title:"T", height:5000}` → `height 2000`, a file `html/<renderId>.html` containing `taskflow-theme` and `<p>hi</p>`, no `.part` left, ledger has it; both `html` and `path` → `invalid_request`; title `"   "` → `invalid_request`; missing image → `images_missing` with the path and no file left behind; a store over budget → `unavailable`, no file; **deletion during publish**: a store wrapper whose `openWriter` triggers `store.remove(sessionId)` before the write → `unavailable`, no file, nothing in the ledger; **snapshot**: publish from `path` with an inlined image, then change the page file and delete the image → the stored file's bytes are unchanged.
  - `media-store` test: a name `abc-1.html` in area `html` is accepted; `x.htm` is not.
- [x] **Step 2: Run** each file → fails.
- [x] **Step 3: Implement** `render-ledger.ts`, `tool-render.ts`, `html-render-service.ts`, `baseline-theme.ts` and the store change. Don't touch `index.ts` (Section 3 builds the service there).
- [x] **Step 4: Run** → passes.
- [x] **Step 5: Commit** `feat(backend): html render publish into the media store, with a per-session ledger`.

### Task 2.3: Minting, serving, capability, persistence

- [x] **Step 1: Write failing tests:**
  - `media-access` test: minting `{kind:"html-render", renderId}` for a published render → URL ending `/<renderId>.html`; two mints 1 s apart starting exactly on a 30-minute boundary (the harness's `START`) → identical URL; one mint each side of a bucket edge → different URLs; an unknown renderId → "Media not-found"; another session's renderId → not-found; a token whose claims say `area: "html"` resolves.
  - `handlers/session` test: `MSG.MEDIA_URL_CREATE` with `{kind:"html-render", renderId:"abc"}` reaches `mint`; `renderId:"../x"` → "Invalid media request".
  - `media-routes` test: GET the minted URL → 200, `text/html; charset=utf-8`, CSP exactly `HTML_RENDER_PAGE_CSP`, `nosniff`; `?fullscreen` → 200, body = file + `HTML_RENDER_ESCAPE_SCRIPT`, `Content-Length` matches the body, no `ETag`; `?fullscreen` with `Range: bytes=0-9` → 200 full body; `?fullscreen` with the plain response's `If-None-Match` → 200; `HEAD ?fullscreen` → same headers, empty body; a cancelled fullscreen stream releases its slot (the route's existing slot-count assertion); a PNG's headers are unchanged.
  - `system.test.ts`: `media.htmlRender === true`.
  - Persistence (**Review Focus 3**), beside the existing precedents in `services/sdk/__tests__/sdk-session-manager.test.ts`:
    - next to :1196 ("outputImages and generatedImages survive log compaction…"): a `tool_call` with a valid `htmlRender` keeps it through `TaskStore.compactSdkLogBuffer(buf, 16 * 1024)` → `registerLiveSession` → snapshot; one with `renderId: "../x"` loses it;
    - next to :1132: the field survives a history page with a tight byte limit (`getHistoryPage(id, "1", 16 * 1024)`) and replay from `store.readSdkSessionEvents`.
  - End to end, extending `services/media/__tests__/media-end-to-end.test.ts`, with a production-shaped log (a render tool item completed by a single `item.upsert` with no later deltas, as Codex emits it, followed by enough later turns to push past `keepBytes`):
    - **kept suffix:** compact with a `keepBytes` that keeps the render's upsert → after `h.lifecycle.prepareForShutdown()` and `boot(h.tempDir)`, page the history with a small limit and follow `nextCursor` until the item appears, then `mint` its `htmlRender` through `MSG.MEDIA_URL_CREATE` and GET it → 200 with the stored bytes;
    - **checkpoint:** the render's upsert falls in the discarded prefix while a later retained line still references the item (an `item.delta` for it) → the item comes back from the metadata checkpoint with `htmlRender`, and mint + GET work;
    - **dropped:** the render's upsert and everything about it fall in the discarded prefix → the item is gone from the transcript, exactly like a dropped `outputImages` tool item (the existing compaction contract; spec "The transcript item"), and the file stays in `html/` until the session is deleted.
    - Closing the session → the render URL 404s and the `html/` dir is gone.
- [x] **Step 2: Run** each file → fails.
- [x] **Step 3: Implement** the session-handler, media-access, route, system and task-store changes (and the e2e `boot()` wiring).
- [x] **Step 4: Run** the backend tests for touched files → pass; `bun run typecheck` → pass.
- [x] **Step 5: Commit** `feat(backend): serve html renders through signed media URLs`.

## Done when

All tests above pass, typecheck and lint (config copy, see `handoff.md`) pass, and `handoff.md` records: the `baselineTheme` source, and the exact render URL lifetime.
