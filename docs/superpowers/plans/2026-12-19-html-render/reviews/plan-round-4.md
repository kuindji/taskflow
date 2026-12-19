# Plan review, round 4: live pages in chat (`html_render`)

Read-only review of the folded plan (`docs/superpowers/plans/2026-12-19-html-render.md`, `s1-shared.md`–`s7-verification.md`, `chain.md`, `handoff.md`) against the spec (`docs/superpowers/specs/2026-12-19-html-render-design.md`), the Taskflow worktree, and the t3code clone at `6e8a3394`.

**Round-3 fix check:** All six round-3 folds verified against Taskflow and t3code:
- Section 1 Task 1.3 (`MintedMediaUrl.expiresAt`, `recoverHtmlRenderUrl`, updated assertions/fakes) and its users in Sections 5 and 6 match `media-url-cache.ts`, `media-url-cache.test.ts:459,474,476`, `MediaViewerSession.test.ts:48,61-66,438-443`, `media-file-cache.test.ts:51-57`, and t3code `HtmlRenderFrame.tsx:107-115` / `HtmlRenderWebView.tsx:225-241`.
- Index dependencies table and non-overlapping S5/S6 file lists are consistent across the index, `s1`, `s5`, and `s6`.
- `s5` Task 5.1's `scrollIntoView` containment browser test matches t3code `BrowserDocumentFrame.browser.test.tsx:313-404` and `bootstrap.js:128`.
- `s4` interfaces (`executable(signal?)`, `measureHtmlHeights` taking `theme` with `HTML_RENDER_MEASURE_FONTS`, `captureHtmlScreenshot` taking `onProxyRefused`) match t3code `HtmlRender.ts:519-521` and `s4` Task 4.2.
- `s2` 30-minute bucket rule `(Math.floor(t / 1_800_000) + 1) * 1_800_000` is sound with `media-access.test.ts:21` `START = 1_800_000_000_000` and `media-url-cache.ts:103` `refreshTime`.
- `s1` `taskflow-theme` id rename and `no t3-` generated-asset check match `bootstrap.js:69,108`.

## Blockers

None.

## Majors

### M1. `HtmlRenderDocument` has no source for `imageOpen`

- **Plan:** `docs/superpowers/plans/2026-12-19-html-render/s5-desktop.md:19-27, 40-46, 59`; `docs/superpowers/plans/2026-12-19-html-render/s1-shared.md:14-17`
- **Code:** `packages/session-ui/src/media/media-context.ts:14-31`; `packages/session-ui/src/media/MediaContext.tsx:78, 97-128`; t3code `apps/web/src/components/files/BrowserDocumentFrame.tsx:371, 476, 542-544`
- **What is wrong:** `s5-desktop.md:40-46` defines `htmlRenderBridgeAction(data, ctx: { fromFrame, frameFocused, userActivated, imageOpen })` so Escape is ignored while an image viewer is open, and `:59` opens images via `MediaContext`'s `openViewer` (the shared `MediaLightbox`). In t3code (`BrowserDocumentFrame.tsx:371, 476, 542-544`), `HtmlRenderDocument` owns its own `expandedImage` state and renders `<ExpandedImageDialog>` locally, so `imageOpen` is local state. In Taskflow, `SdkMediaProvider` (`MediaContext.tsx:78, 120-128`) owns `viewer` and renders `<MediaLightbox>`, and `SessionMedia` (`media-context.ts:14-31`) does not expose whether the viewer is open. Neither `s1-shared.md` nor `s5-desktop.md` adds `viewerOpen` to `SessionMedia` (and `s5-desktop.md` does not list `media-context.ts` or `MediaContext.tsx` in Files because Section 1 owns `SessionMedia` to keep Sections 5 and 6 disjoint). An implementer in Section 5 has no way to read `imageOpen` without either modifying `SessionMedia` ad hoc or hardcoding `false`.
- **Fix:** In `s1-shared.md` (alongside `htmlRenderSupported`), add optional `viewerOpen?: boolean` to `SessionMedia` (`packages/session-ui/src/media/media-context.ts`) and expose `viewerOpen: viewer !== null` from `SdkMediaProvider` (`packages/session-ui/src/media/MediaContext.tsx`, adding `viewer !== null` to the `useMemo` deps; optional so `packages/mobile/src/session/media/MediaProvider.tsx` needs no change). In `s5-desktop.md`, specify that `HtmlRenderDocument` passes `imageOpen: media?.viewerOpen ?? false` into `htmlRenderBridgeAction`.

### M2. `readHtmlRenderImageRequest` has no `src` scheme constraint or test in Section 1, risking a host-side CSP bypass

- **Plan:** `docs/superpowers/plans/2026-12-19-html-render/s1-shared.md:106-107, 140-150`; `s5-desktop.md:21`; `s6-mobile.md:54`; `docs/superpowers/plans/2026-12-19-html-render.md:36`
- **Code & spec:** `docs/superpowers/specs/2026-12-19-html-render-design.md:36`; t3code `packages/shared/src/htmlRender.ts:357-363`; `packages/session-ui/src/media/media-items.ts:100-121`; `packages/shared/src/utils/markdown-media.ts:79-99`; `packages/mobile/src/native/media-file-store.ts:49-60`
- **What is wrong:** `s1-shared.md:106` explicitly constrains `readHtmlRenderLinkRequest` to `http(s)` and pins it in Task 1.2 (`:146`), but `s1-shared.md:107` gives `readHtmlRenderImageRequest` no URL-scheme rule and Task 1.2 has no test for it. t3code's `isHtmlRenderImageSource` (`htmlRender.ts:357-363`) accepts `http://`, `https://`, `data:image/*`, untyped `data:;...`, and `data:application/octet-stream;...`. If Section 1 ports t3code's validator verbatim:
  1. `http://` URLs pass through `mediaItemFromDestination` (`media-items.ts:110-120`) as `{ kind: "direct" }` and are fetched by the unsandboxed host (`MediaLightbox`'s `<img>` on desktop; `expo/fetch` in `media-file-store.ts:53` on mobile), letting a sandboxed page bypass the page CSP's `default-src https: data: blob:` rule to probe `http://127.0.0.1:<port>/...` or LAN `http://` hosts on click.
  2. Untyped/generic `data:` URIs pass `readHtmlRenderImageRequest` only to be rejected by `mediaItemFromDestination` (`media-items.ts:112-113`), whose `mediaMimeType` requires `data:image/...`.
  3. Conversely, if an implementer omits scheme filtering and passes `src` straight to `mediaItemFromDestination`, `classifyMarkdownMediaSource` (`markdown-media.ts:89-99`) classifies `file://` and `/abs/path` as `{ kind: "file" }`, letting a page mint backend files.
  Both `s5-desktop.md:21` and `s6-mobile.md:54` already state `data:image/*` (images only), so Section 1 should enforce the same contract.
- **Fix:** State the allowed `src` rule on `readHtmlRenderImageRequest` in `s1-shared.md:107`: accept `data:image/*` only (matching `s5-desktop.md:21` and `s6-mobile.md:54`; or `data:image/*` and `https://` if CDN images should also zoom, still refusing `http://`, `file://`, bare paths, `javascript:`, `data:text/html`, and untyped `data:`). Add a Task 1.2 test pinning accepted and rejected `src` values (including `http://127.0.0.1/a.png`, `file:///etc/passwd`, `/etc/passwd`, `data:text/html,...`).

## Minors

### m1. Section 2 creates an unused `htmlRenderService` in `index.ts` that fails oxlint and sits below `sessionLifecycle`

- **Plan:** `docs/superpowers/plans/2026-12-19-html-render/s2-backend-render.md:34, 152, 197`; `s3-mcp-drivers.md:24`
- **Code:** `.oxlintrc.json:103-111`; `packages/backend/src/index.ts:340-355, 433-444`
- **What is wrong:** `s2-backend-render.md:34` tells Section 2 to instantiate `htmlRenderService` in `index.ts` "next to `mediaAccess`" while leaving all usage to Section 3 ("export nothing new from it; Section 3 wires it into the MCP route and driver context"). Because `.oxlintrc.json:103` sets `no-unused-vars: "error"` (and Global Constraints forbid lint disables), an unused `const htmlRenderService` fails Section 2's lint check. In addition, `createSessionLifecycle` (`index.ts:340`) runs ~90 lines *above* `mediaAccess` (`index.ts:433`), so Section 3 cannot pass `htmlRenderService.ledger` into `createSessionLifecycle` without moving the instantiation up anyway.
- **Fix:** Remove the `index.ts` edit from Section 2 (and drop "the `index.ts` variable name of the service" from `s2-backend-render.md:197`). Have Section 3 instantiate `htmlRenderService` in `index.ts` above `createSessionLifecycle`, sharing one `forbiddenRoots` constant with `mediaAccess`, and wire it into `createSessionLifecycle` and `registerApiRoutes` in the same commit.

### m2. `WebSocketProvider.test.tsx:74-78` will break silently after Section 1 adds `SdkSessionMedia.htmlRenderSupported`

- **Plan:** `docs/superpowers/plans/2026-12-19-html-render/s1-shared.md:14-17, 130`
- **Code:** `packages/ui/src/providers/WebSocketProvider.test.tsx:74-78`
- **What is wrong:** `WebSocketProvider.test.tsx:74-78` asserts `expect(useBackendStore.getState().mediaById.local).toEqual({ origin: ..., readSupported: true, attachmentsSupported: false })`. Unlike the typed `const MEDIA: SdkSessionMedia` fixtures in other tests (which `bun run typecheck` catches immediately), `toEqual` accepts `unknown`, so `typecheck` passes while `WebSocketProvider.test.tsx` breaks; Task 1.1 only lists `backend-store.test.ts` and `connection-controller.test.ts`.
- **Fix:** Name `packages/ui/src/providers/WebSocketProvider.test.tsx` in Section 1 Task 1.1 alongside the capability producer tests so it is updated and run in Section 1.
