# Section 6: Phone and iPad: WebView, feed rows, full screen

**Implementer:** Neon for Tasks 6.1–6.3 (code and unit tests). **Opus** for Task 6.4 (simulator and device checks; owner decision 2026-12-19). **Review:** Sol (Mode A) after Task 6.3, before 6.4.

t3code sources: `apps/mobile/src/features/threads/HtmlRenderWebView.tsx` (306 lines: `HtmlRenderWebView`, `ThreadHtmlRender`, `htmlRenderRowHeight`, `OVERFLOW_SCRIPT`), `apps/mobile/src/lib/htmlRenderTheme.ts` (56 lines), the full-screen body in `apps/mobile/src/features/files/AttachmentDocumentBody.tsx:98-100`, `apps/mobile/src/lib/webViewDecelerationRate.ts`. **Not ported:** the Android WebView patch, `FilePreviewModal` routing (Taskflow opens images from a page in its own viewer instead), mobile-nitro.

## Files

- Modify `packages/mobile/package.json`: add `react-native-webview` at the version `bunx expo install react-native-webview` picks for this Expo SDK. It's a native module, so it needs prebuild and a new app build (no Expo config plugin is needed for iOS).
- Create `packages/mobile/src/session/html-render/`:
  - `HtmlRenderView.tsx`: the WebView, inline or full screen.
  - `HtmlRenderRow.tsx`: a feed row with a title, an expand button and an inline view.
  - `HtmlRenderScreen.tsx`: full screen in a React Native `Modal` (`presentationStyle="fullScreen"`), with a close button.
  - `web-view-scroll.ts`: the pure gesture rules.
  - tests.
- Create `packages/mobile/src/lib/html-render-theme.ts`: `mobileHtmlRenderTheme`.
- Modify `packages/mobile/src/connection/ConnectionProvider.tsx` (~:35-41): besides `buildMobileTheme(source)`, keep `deriveTheme(source).css` (the same source, so machine overrides such as `--chart-1` survive) and expose it as `themeCss: CssVariables` on the connection context. `MobileTheme` has no chart, popover or ring fields, so the page theme can't be rebuilt from it.
- Modify `packages/mobile/src/lib/feed-rows.ts`: `FeedRow` gains `{ kind: "html-render"; id: string; itemId: string; render: SdkHtmlRender }`. `buildFeedRows(state, sessionWorking, options: { htmlRenderSupported: boolean })` (today `buildFeedRows(state, sessionWorking)`, `:60`) emits one per completed render in a work group, right after that group's `work` row, in item order, with `id = "html-render:" + itemId`, and none when `htmlRenderSupported` is false. Add a `sameHtmlRenderRow` comparator.
- Modify `packages/mobile/src/session/ChatFeed.tsx`:
  - `renderRow`: the new row.
  - The `buildFeedRows` call (~:64) passes `htmlRenderSupported` from the media context (Section 1 adds it) and lists it in the `useMemo` deps.
  - `LegendList` (~:122-127, today a single `estimatedItemSize={90}`): add `getFixedItemSize` returning `htmlRenderRowHeight(htmlRenderFrameHeight(row.render, contentWidth))` for `html-render` rows and `undefined` for the rest, and `getItemType` returning the row kind (t3code `ThreadFeed.tsx:5089-5099, 5372, 5388`). `contentWidth` is the feed's measured content width (the same width `HtmlRenderRow` lays out at). Also pass `extraData={contentWidth}`: the installed LegendList drops cached fixed sizes only when `extraData` or the presence of `getFixedItemSize` changes (`@legendapp/list/react-native.js:9597-9611`), not when the callback's closure does, so a rotation or Split View resize would keep the old heights.

## Interfaces

**Consumes:** Section 1's `recoverHtmlRenderUrl`, `FrozenHtmlRenderUrl` (session-ui core), `SdkHtmlRender`, `htmlRenderFrameHeight`, `htmlRenderThemeFragment`, `htmlRenderThemeMessage`, `HTML_RENDER_NATIVE_OPEN_IMAGE_SCRIPT`, `readHtmlRenderImageRequest`; the session-ui core media hooks the phone already uses (`useMediaUrl`); the phone's viewer and its web-link rule (`lib/web-link.ts` `webLinkUrl`).

**Produces:**

```ts
// lib/html-render-theme.ts
export function mobileHtmlRenderTheme(css: CssVariables): HtmlRenderTheme;
// htmlRenderThemeFromCssVariables(css, appearance, HTML_RENDER_DEFAULT_FONTS) (WebViews can't load
// the app's bundled fonts). appearance = isLightColor(css["--background"]) ? "light" : "dark",
// the desktop rule (useTheme.ts:17, color-utils.ts isLightColor).

// session/html-render/web-view-scroll.ts
export interface PageOverflow { x: boolean; y: boolean }
export function webViewScrollProps(nested: boolean, overflow: PageOverflow): {
    scrollEnabled: boolean;      // !nested || overflow.x || overflow.y
    nestedScrollEnabled: boolean; // nested && overflow.y
    bounces: boolean;             // !nested
    showsVerticalScrollIndicator: boolean;   // !nested
    showsHorizontalScrollIndicator: boolean; // !nested
};

// session/html-render/HtmlRenderView.tsx
export function HtmlRenderView(props: { render: SdkHtmlRender; nested: boolean; width: number }): ReactElement;

// session/html-render/HtmlRenderRow.tsx
export function htmlRenderRowHeight(frameHeight: number): number;   // 32 (header) + frame + 8 (margin), t3code HtmlRenderWebView.tsx:28-34
```

Behaviour (t3code's `HtmlRenderWebView`, with these specifics):
- **Source:** `{ uri: url + htmlRenderThemeFragment(initialTheme) }`, where `initialTheme` is frozen at mount (`useState(theme)`, t3code :105, 113) and the URL is frozen as on desktop (Section 5 **URL**: `FrozenHtmlRenderUrl` from the first ready state), so neither a theme change nor a background re-mint changes `source.uri`. The WebView is keyed `${url}:${attempt}`.
- **Inline height:** `htmlRenderFrameHeight(render, width)` (no live height on the phone, as in t3code). The row is a 32 pt header, then the frame, then an 8 pt margin.
- **Injected scripts:** t3code's `OVERFLOW_SCRIPT` posts `{type:"taskflow-html-render-overflow", x, y}`; the view feeds it to `webViewScrollProps`. `HTML_RENDER_NATIVE_OPEN_IMAGE_SCRIPT` posts open-image requests; those open the phone's media viewer for `data:image/*` sources (images only).
- **Navigation:** `onShouldStartLoadWithRequest` allows subframes, and allows a top-frame load only for the same URL ignoring the fragment. `onOpenWindow` opens `webLinkUrl(url)` in the browser and ignores anything else. Set `allowsInlineMediaPlayback`. `originWhitelist` stays the library default.
- **Theme:** `theme = mobileHtmlRenderTheme(useConnection().themeCss)`. Live changes go in through `injectJavaScript("window.postMessage(" + JSON.stringify(htmlRenderThemeMessage(theme)) + ", '*'); true;")`, only after the first load and only when the theme differs from the last one shown (a `shownTheme` ref, t3code :112-119); `onLoadEnd` injects when the theme changed while loading (:169-173); a content-process restart resets `shownTheme` (:126).
- **Gestures:** t3code has no iOS two-finger code (its two-finger rule is in an Android-only patch). Port the `webViewScrollProps` rules as they are; Task 6.4 checks two-finger gestures on iOS, and a failure there goes back to Neon with the observed behaviour.
- **States:** a spinner until `onLoadEnd`. `onError` / `onHttpError`: one automatic `recoverHtmlRenderUrl`, then "Page unavailable" with a tap that runs it again. A web content process termination: one automatic `recoverHtmlRenderUrl` (a fresh URL if the frozen one expired meanwhile; else the same URL with `attempt + 1`, a remount), then the error.
- **Full screen:** `nested={false}`, 16 pt side gutter, the theme's background, bounces on.

## Tasks

### Task 6.1: Theme mapping and gesture rules

- [ ] **Step 1: Write failing tests:**
  - `html-render-theme.test.ts`: `deriveTheme(source).css` for a dark source → `appearance "dark"`, `variables["--background"]` equal to its background, and every variable named in `HTML_RENDER_THEME_GUIDE` present; a source with `overrides: { "--chart-1": "#ff00aa" }` → `variables["--chart-1"] === "#ff00aa"`; a `#808080` background (luminance between the shared 0.179 threshold and 0.5) → `"light"`, as desktop decides.
  - `web-view-scroll.test.ts` (**Review Focus 1**, prop rules only; the gestures themselves are checked on devices in Task 6.4): nested with no overflow → `scrollEnabled false`; nested with `y` overflow → `scrollEnabled true, nestedScrollEnabled true`; nested with only `x` overflow → `scrollEnabled true, nestedScrollEnabled false`; not nested → `scrollEnabled true, bounces true`.
- [ ] **Step 2: Run** each file on its own from the repo root: `bun test packages/mobile/src/lib/html-render-theme.test.ts`, then `bun test packages/mobile/src/session/html-render/web-view-scroll.test.ts` → fail.
- [ ] **Step 3: Implement** both modules.
- [ ] **Step 4: Run** → passes.
- [ ] **Step 5: Commit** `feat(mobile): html render theme mapping and WebView gesture rules`.

### Task 6.2: Feed rows

- [ ] **Step 1: Write failing tests** in `lib/feed-rows.test.ts`: a work group with a completed render → rows `[work, html-render]` with id `html-render:<itemId>`; a running render → no html-render row; two renders → two rows in item order; `htmlRenderSupported` false → no rows; the row ids are stable across a rebuild with a new streaming chunk. In a `ChatFeed` (or extracted helper) test: `getFixedItemSize` for a render row with `{height:400}` at content width 390 → 440 (32 + 400 + 8), with measured `heights` → 32 + `htmlRenderFrameHeight(render, 390)` + 8, and `undefined` for other rows. With LegendList mocked to capture its props: the feed passes `extraData` equal to the content width, and after a width change with the same row ids, `extraData` changes and `getFixedItemSize` returns the height for the new width.
- [ ] **Step 2: Run** → fails.
- [ ] **Step 3: Implement** the row kind, the `buildFeedRows` option, the comparator and the `LegendList` sizing.
- [ ] **Step 4: Run** → passes.
- [ ] **Step 5: Commit** `feat(mobile): html render rows after their work group`.

### Task 6.3: WebView, row and full screen

- [ ] **Step 1:** `bunx expo install react-native-webview` in `packages/mobile`. Add this section's ported files to `THIRD_PARTY_LICENSES.md` (Global Constraints), then `bun packages/mobile/scripts/gen-licenses.ts` and commit the regenerated `packages/mobile/src/generated/licenses.json`. Then `bun install` at the repo root (worktree quirk: the temporary `.worktrees/@kuindji` symlink, per chat-media `handoff.md`).
- [ ] **Step 2: Write failing tests** (component tests with the WebView mocked, as the repo mocks other native modules; one file per `bun test` run): `HtmlRenderRow` shows the title and an expand button; expand opens `HtmlRenderScreen`; the WebView `source.uri` contains `#theme=`; a background re-mint keeps the first URI; `onError` with a same-URL recovery remounts the WebView (its key changes) and a second error shows "Page unavailable"; a content-process termination after the frozen URL's `expiresAt` → `source.uri` is the fresh URL; **Review Focus 5 (phone):** after `onLoadEnd`, a theme change calls `injectJavaScript` with a `host-context-changed` message and leaves `source.uri` unchanged, and re-rendering with the same theme injects nothing; a theme change before `onLoadEnd` is injected on `onLoadEnd`; `onShouldStartLoadWithRequest` returns false for `https://evil.test` as a top-frame load and true for the same URL with another fragment.
- [ ] **Step 3: Run** → fails.
- [ ] **Step 4: Implement** `HtmlRenderView.tsx`, `HtmlRenderRow.tsx`, `HtmlRenderScreen.tsx` and the `ChatFeed` change.
- [ ] **Step 5: Run** the tests → pass; `bun run typecheck` → passes; `APP_VARIANT=development bunx expo prebuild --platform ios --no-install` and `LANG=en_US.UTF-8 pod install` (Ruby 4 encoding error otherwise) succeed.
- [ ] **Step 6: Commit** `feat(mobile): live html renders in the chat with full screen`.
- [ ] **Step 7:** Run the Sol review, triage, fix. Then hand off to Opus for Task 6.4 (see `chain.md`).

### Task 6.4: Simulator and device checks (Opus)

Use the dev backend sandbox (recipe in `handoff.md`) with a fixed test session that holds four renders: a three.js scene from a CDN that rotates on drag and zooms on pinch, a tall page that overflows vertically, a chart using `--chart-1`, and the Section 5 network fixture (`http:`/`ws:` requests to the backend and the LAN, an `https:` CDN script as the positive control). The phone connects over **Tailnet**, as owners use it. Follow the user's device rules (agent-device, `AGENT_DEVICE_IOS_TEAM_ID`, open by bundle id, shut the simulator down after). Install the **dev** variant (`com.bearingkind.taskflow.dev`, next to TestFlight) on the simulator first, then the iPhone 15 Pro and the iPad Pro.

- [ ] **Step 1:** On the iPhone simulator: horizontal drag rotates the scene; a vertical drag on it scrolls the chat; a two-finger pinch on the scene zooms it and doesn't scroll or zoom the chat (if agent-device can't do a two-finger gesture, leave it to the owner and say so); the tall page scrolls inside itself; the network fixture matches Section 5's expectations for the owner's CSP decision (read the page's own on-screen log); expand → full screen → close.
- [ ] **Step 2:** Switch the machine theme on the desktop → the open page recolours without reloading.
- [ ] **Step 3:** Repeat Steps 1–2 on the iPhone 15 Pro and the iPad Pro (iPad in landscape and in a narrow Split View if agent-device can set it; otherwise leave that to the owner). After a width change (rotation or Split View) the render rows take the new width's height with no overlap or gap.
- [ ] **Step 4:** Screenshots to `reviews/s6/`, results in `handoff.md`. A failure → back to Neon with a failing test.

## Done when

Tests pass, typecheck and lint (config copy) pass, prebuild succeeds, and Task 6.4's checks are recorded.
