# Live pages in chat (`html_render`) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Chat agents get t3code's `html_preview` and `html_render` MCP tools, and a posted page shows live and interactive in the transcript on desktop, iPhone and iPad.

**Architecture:** Port t3code (`main` at `6e8a3394`). The backend serves a loopback-only MCP endpoint (`POST /api/mcp`, the per-session `sdk-agent` token as bearer) that every driver is given. `html_render` stores a themed, image-inlined snapshot of the page in the session's media store and records it; the driver attaches the record to the completed `tool_call` item as `htmlRender`. Clients mint a signed media URL for `{ kind: "html-render", renderId }` and show the page in a sandboxed iframe (desktop) or a WebView (phone). `html_preview` and height measurement use a pinned chrome-headless-shell the backend downloads on first use.

**Tech Stack:** Bun backend (`packages/backend`), shared types and page assets (`packages/shared`), React desktop chat (`packages/session-ui`, hosted by `packages/ui`), Expo iOS app (`packages/mobile`, new dependency `react-native-webview`).

**Spec:** `docs/superpowers/specs/2026-12-19-html-render-design.md` (owner-approved 2026-12-19).

## Sections

Each section runs in a fresh session. Read [handoff.md](2026-12-19-html-render/handoff.md) first, then this index (Global Constraints, Shared Interfaces, Review Focus), then only your section. [chain.md](2026-12-19-html-render/chain.md) says who implements what and how sessions chain.

| # | Section | Depends on |
|---|---|---|
| 1 | [Shared contracts and page assets](2026-12-19-html-render/s1-shared.md) | – |
| 2 | [Backend: render store, publish and serving](2026-12-19-html-render/s2-backend-render.md) | 1 |
| 3 | [Backend: MCP endpoint, driver wiring, live agent check](2026-12-19-html-render/s3-mcp-drivers.md) | 2 |
| 4 | [Backend: headless Chrome, `html_preview`, height measurement](2026-12-19-html-render/s4-headless-chrome.md) | 3 |
| 5 | [Desktop: page frame, full screen, theme](2026-12-19-html-render/s5-desktop.md) | 1 (types, capability field, URL recovery), 2 (serving), 3 (live checks), 4 (headless Chrome for the Escape test) |
| 6 | [Phone and iPad: WebView, feed rows, full screen](2026-12-19-html-render/s6-mobile.md) | 1 (types, capability field, URL recovery), 2 (serving), 3 (live checks) |
| 7 | [Verification and final review](2026-12-19-html-render/s7-verification.md) | all |

Sections 5 and 6 edit no common files (Section 1 owns the shared `SdkSessionMedia.htmlRenderSupported` field, both capability producers, `MintedMediaUrl.expiresAt` and `recoverHtmlRenderUrl`), so their order doesn't matter: Section 5 can start after Section 4, Section 6 after Section 3.

## Global Constraints

- **Owner scope update (2026-12-20):** current delivery agent acceptance is Claude, Codex and Antigravity. Kimi and OpenCode are deferred (OpenCode for now); preserve their existing driver code/tests, but they do not block this chain. The Antigravity wrapper approach was resolved with Neon at the owner's request and passed live acceptance and Sol 6.2 review.

- Copy t3code from `6e8a3394` (`https://github.com/pingdotgg/t3code`). Every ported file starts with `// Ported from t3code (MIT): <path> at 6e8a3394 (<what>).` Each section also lists the files it ports in `THIRD_PARTY_LICENSES.md` under a t3code entry for commit `6e8a3394` (the existing entry is pinned to `33ee8713`; Section 1 adds the new entry, later sections append to it), and adds any new third-party package. Section 6 regenerates the phone's `licenses.json`., as TSK-20 did.
- Product names in copied text: "T3" / "T3 Code" → "Taskflow". The guide texts are otherwise verbatim (Section 1 pins them).
- Limits (verbatim from the spec): inline `html` 1–512,000 characters; a `path` file ≤ 25 MiB; each image ≤ 10 MiB; page total ≤ 25 MiB; `height` clamped to 80–2,000; client fit ≤ 20,000; `title` 1–200 characters; preview width 240–1,600, default 728; measure widths `[320, 375, 430, 520, 640, 728, 860, 1000, 1144]`; ≤ 24 stored heights; ≤ 2 concurrent browsers; measure timeout 6 s; preview timeout 20 s.
- Page CSP header: `sandbox allow-scripts allow-forms allow-popups allow-downloads; default-src https: data: blob: 'unsafe-inline' 'unsafe-eval'; form-action https:` (exported as `HTML_RENDER_PAGE_CSP`). The fetch directives keep a page from reaching `http:`/`ws:` hosts (LAN, loopback, Tailnet IPs) through the client while CDN `https:` assets load. *(Owner confirmed 2026-12-20.)* Desktop iframe `sandbox="allow-scripts allow-forms"`. Never `allow-same-origin`.
- The MCP endpoint answers loopback only, `sdk-agent` principals only, and 403 to any request with an `Origin` header (including `null` and `file://`, which the general auth layer allows). MCP server name: `taskflow`. Authenticated MCP requests get a 120 s HTTP deadline (Bun's default idle timeout is 10 s).
- Local file access (`path`, inlined images), one shared reader for both: TSK-20's pre-filesystem refusals (`~`, UNC/device/drive-relative/ADS Windows forms), absolute path, `realpath` (a symlink is followed; the **resolved** target must pass every rule), outside `forbiddenRoots` (the list `index.ts` builds for media access), opened `O_NOFOLLOW` on the canonical path with TSK-20's identity re-check, regular file, `nlink === 1`, bounded read; a page's resolved target must end in `.html`/`.htm` and start with `<!doctype html` or `<html` (case-insensitive, after leading whitespace/BOM); images must pass t3code's magic-byte check. Applies in every permission mode.
- Neither tool ever triggers an approval prompt.
- Repo rules: `bun` only; no `as any`; reusable types in `packages/shared/src/types/`, apart from implementation; nothing exported that nothing imports; never disable an oxlint rule; reuse before writing (TSK-20's media store, signer, `useMediaUrl`, lightbox, theme hooks).
- New item and resource fields must survive every path an item takes (compaction checkpoint, live upserts, `.sdk.jsonl` replay, later upserts that replace an item, history paging), as `00-design.md` of chat media lists (`docs/superpowers/plans/2026-12-18-chat-media/00-design.md`, "Wire types").
- Capability, not protocol bump: `SystemInfo.media.htmlRender: true` advertises the feature. Clients without it never mint render URLs.

## Shared Interfaces

Defined in Section 1; every later section uses these names exactly.

```ts
// packages/shared/src/types/html-render.ts
export interface SdkHtmlRender {
    renderId: string;                       // [a-z0-9-], ≤ 64 chars, server-generated
    title: string;                          // 1–200 chars
    height: number;                         // 80–2000, the agent's frame height
    heights?: [width: number, height: number][]; // measured, sorted by width, ≤ 24
}
export interface HtmlRenderTheme {
    appearance: "dark" | "light";
    variables: Record<string, string>;      // "--background" → "#rrggbb", …
}
export interface HtmlRenderFonts { sans: string; mono: string }

// packages/shared/src/types/media.ts (additions)
//   SdkMediaResource gains   | { kind: "html-render"; renderId: string }
// packages/shared/src/types/sdk.ts
//   SdkToolCallItem gains    htmlRender?: SdkHtmlRender
// packages/shared/src/types/system.ts
//   SystemInfo.media gains   htmlRender?: boolean
// packages/session-ui/src/types.ts (Section 1)
//   SdkSessionMedia gains    htmlRenderSupported: boolean   // from SystemInfo.media.htmlRender === true
```

Shared constants and functions (Section 1, `packages/shared/src/utils/html-render/`): the `HTML_RENDER_*` / `HTML_PREVIEW_*` constants and guide texts, `clampHtmlRenderHeight`, `readHtmlRenderReference`, `htmlRenderFrameHeight`, `createHtmlRenderHeightFollower`, `isHtmlRenderToolName`, `isHtmlPreviewToolName`, `htmlRenderThemeFromCssVariables`, `htmlRenderThemeFragment`, `htmlRenderThemeMessage`, `injectHtmlRenderBootstrap`, `readHtmlRenderContentHeight`, `readHtmlRenderLinkRequest`, `readHtmlRenderImageRequest`, `readHtmlRenderEscape`, `htmlRenderResult`, `HTML_RENDER_PAGE_CSP`, `HTML_RENDER_ESCAPE_SCRIPT`, `HTML_RENDER_NATIVE_OPEN_IMAGE_SCRIPT`, `HTML_RENDER_CONTAIN_SCROLL_FRAGMENT`. Signatures are in `s1-shared.md`.

Backend services (Sections 2–4) and the driver context field (`SdkDriverStartContext.mcp`, `SdkDriverStartContext.htmlRenders`) are defined in their sections' Interfaces blocks.

## Review Focus

The inputs the spec implies that are most likely to bite, each pinned by a test in the owning section:

1. **A 3D preview on the phone:** horizontal and two-finger drags go to the page (it rotates), a vertical drag scrolls the chat unless the page itself overflows vertically. Pinned in Section 6 (`webViewScrollProps` for the WebView props; the gestures themselves by Task 6.4's simulator and device results).
2. **Two `html_render` calls in one turn** (or in parallel): each tool row shows its own page, never the other's or the same one twice, including when an agent drops the result or completes the calls out of order. Pinned in Section 2 (ledger matching by reported `renderId`, else by the call's input, else nothing; t3code's `matchingPageIndex`) and Section 3 (drivers carry an attached render forward before any lookup).
3. **Reopening a session after a backend restart or compaction:** the page is still there wherever its tool item is (compaction drops whole old turns, renders included, as it drops their images). Pinned in Section 2 (kept suffix and metadata checkpoint, replay, a tight history page, then mint and GET, end to end) and Section 3 (a replaced upsert carries it forward).
4. **A page that keeps resizing itself** (height feedback loop): the frame settles instead of jittering. Pinned in Section 1 (`createHtmlRenderHeightFollower`).
5. **Switching the machine theme while a page is open:** the page recolours without reloading. Pinned in Section 1 (`htmlRenderThemeMessage`), Section 5 (the frame posts it on change without changing `src`) and Section 6 (the WebView injects it without changing `source.uri`).
