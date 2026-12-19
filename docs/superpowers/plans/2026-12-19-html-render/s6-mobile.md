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
- Modify `packages/mobile/src/lib/feed-rows.ts`: `FeedRow` gains `{ kind: "html-render"; id: string; itemId: string; render: SdkHtmlRender }`. `buildFeedRows(state, sessionWorking, options: { htmlRenderSupported: boolean })` (today `buildFeedRows(state, sessionWorking)`, `:60`) emits one per completed render in a work group, right after that group's `work` row, in item order, with `id = "html-render:" + itemId`, and none when `htmlRenderSupported` is false. Add a `sameHtmlRenderRow` comparator.
- Modify `packages/mobile/src/session/ChatFeed.tsx`:
  - `renderRow`: the new row.
  - The `buildFeedRows` call (~:64) passes `htmlRenderSupported` from the media context (Section 1 adds it) and lists it in the `useMemo` deps.
  - `LegendList` (~:122-127, today a single `estimatedItemSize={90}`): add `getFixedItemSize` returning `htmlRenderRowHeight(htmlRenderFrameHeight(row.render, contentWidth))` for `html-render` rows and `undefined` for the rest, and `getItemType` returning the row kind (t3code `ThreadFeed.tsx:5089-5099, 5372, 5388`). `contentWidth` is the feed's measured content width (the same width `HtmlRenderRow` lays out at).

## Interfaces

**Consumes:** Section 1's `SdkHtmlRender`, `htmlRenderFrameHeight`, `htmlRenderThemeFragment`, `htmlRenderThemeMessage`, `HTML_RENDER_NATIVE_OPEN_IMAGE_SCRIPT`, `readHtmlRenderImageRequest`; the session-ui core media hooks the phone already uses (`useMediaUrl`); the phone's viewer and its web-link rule (`lib/web-link.ts` `webLinkUrl`).

**Produces:**

```ts
// lib/html-render-theme.ts
export function mobileHtmlRenderTheme(theme: MobileTheme, appearance: "dark" | "light"): HtmlRenderTheme;
// Maps MobileTheme fields to Taskflow CSS variable names, then htmlRenderThemeFromCssVariables
// with HTML_RENDER_DEFAULT_FONTS (WebViews can't load the app's bundled fonts).
// Appearance: the machine theme record's own light/dark if ThemeProvider exposes it; otherwise
// "dark" when the background's relative luminance < 0.5.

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
- **Source:** `{ uri: url + htmlRenderThemeFragment(initialTheme) }`, where `initialTheme` is frozen at mount (`useState(theme)`, t3code :105, 113) and the first ready URL is kept for the view's life, so neither a theme change nor a re-mint changes `source.uri`.
- **Inline height:** `htmlRenderFrameHeight(render, width)` (no live height on the phone, as in t3code). The row is a 32 pt header, then the frame, then an 8 pt margin.
- **Injected scripts:** t3code's `OVERFLOW_SCRIPT` posts `{type:"taskflow-html-render-overflow", x, y}`; the view feeds it to `webViewScrollProps`. `HTML_RENDER_NATIVE_OPEN_IMAGE_SCRIPT` posts open-image requests; those open the phone's media viewer for `data:image/*` sources (images only).
- **Navigation:** `onShouldStartLoadWithRequest` allows subframes, and allows a top-frame load only for the same URL ignoring the fragment. `onOpenWindow` opens `webLinkUrl(url)` in the browser and ignores anything else. Set `allowsInlineMediaPlayback`. `originWhitelist` stays the library default.
- **Theme:** live changes go in through `injectJavaScript("window.postMessage(" + JSON.stringify(htmlRenderThemeMessage(theme)) + ", '*'); true;")`, only after the first load and only when the theme differs from the last one shown (a `shownTheme` ref, t3code :112-119); `onLoadEnd` injects when the theme changed while loading (:169-173); a content-process restart resets `shownTheme` (:126).
- **Gestures:** t3code has no iOS two-finger code (its two-finger rule is in an Android-only patch). Port the `webViewScrollProps` rules as they are; Task 6.4 checks two-finger gestures on iOS, and a failure there goes back to Neon with the observed behaviour.
- **States:** a spinner until `onLoadEnd`. `onError` / `onHttpError`: re-mint once and retry, then "Page unavailable" with a tap to reload. A web content process termination remounts once, then shows the error.
- **Full screen:** `nested={false}`, 16 pt side gutter, the theme's background, bounces on.

## Tasks

### Task 6.1: Theme mapping and gesture rules

- [ ] **Step 1: Write failing tests:**
  - `html-render-theme.test.ts`: a `MobileTheme` with `background "#0b0b0b"` → `appearance` passed through, `variables["--background"] === "#0b0b0b"`, and every variable named in `HTML_RENDER_THEME_GUIDE` present.
  - `web-view-scroll.test.ts` (**Review Focus 1**, prop rules only; the gestures themselves are checked on devices in Task 6.4): nested with no overflow → `scrollEnabled false`; nested with `y` overflow → `scrollEnabled true, nestedScrollEnabled true`; nested with only `x` overflow → `scrollEnabled true, nestedScrollEnabled false`; not nested → `scrollEnabled true, bounces true`.
- [ ] **Step 2: Run** each file on its own from the repo root: `bun test packages/mobile/src/lib/html-render-theme.test.ts`, then `bun test packages/mobile/src/session/html-render/web-view-scroll.test.ts` → fail.
- [ ] **Step 3: Implement** both modules.
- [ ] **Step 4: Run** → passes.
- [ ] **Step 5: Commit** `feat(mobile): html render theme mapping and WebView gesture rules`.

### Task 6.2: Feed rows

- [ ] **Step 1: Write failing tests** in `lib/feed-rows.test.ts`: a work group with a completed render → rows `[work, html-render]` with id `html-render:<itemId>`; a running render → no html-render row; two renders → two rows in item order; `htmlRenderSupported` false → no rows; the row ids are stable across a rebuild with a new streaming chunk. In a `ChatFeed` (or extracted helper) test: `getFixedItemSize` for a render row with `{height:400}` at content width 390 → 440 (32 + 400 + 8), with measured `heights` → 32 + `htmlRenderFrameHeight(render, 390)` + 8, and `undefined` for other rows.
- [ ] **Step 2: Run** → fails.
- [ ] **Step 3: Implement** the row kind, the `buildFeedRows` option, the comparator and the `LegendList` sizing.
- [ ] **Step 4: Run** → passes.
- [ ] **Step 5: Commit** `feat(mobile): html render rows after their work group`.

### Task 6.3: WebView, row and full screen

- [ ] **Step 1:** `bunx expo install react-native-webview` in `packages/mobile`. Then `bun install` at the repo root (worktree quirk: the temporary `.worktrees/@kuindji` symlink, per chat-media `handoff.md`).
- [ ] **Step 2: Write failing tests** (component tests with the WebView mocked, as the repo mocks other native modules; one file per `bun test` run): `HtmlRenderRow` shows the title and an expand button; expand opens `HtmlRenderScreen`; the WebView `source.uri` contains `#theme=`; a re-mint keeps the first URI; **Review Focus 5 (phone):** after `onLoadEnd`, a theme change calls `injectJavaScript` with a `host-context-changed` message and leaves `source.uri` unchanged, and re-rendering with the same theme injects nothing; a theme change before `onLoadEnd` is injected on `onLoadEnd`; `onShouldStartLoadWithRequest` returns false for `https://evil.test` as a top-frame load and true for the same URL with another fragment.
- [ ] **Step 3: Run** → fails.
- [ ] **Step 4: Implement** `HtmlRenderView.tsx`, `HtmlRenderRow.tsx`, `HtmlRenderScreen.tsx` and the `ChatFeed` change.
- [ ] **Step 5: Run** the tests → pass; `bun run typecheck` → passes; `APP_VARIANT=development bunx expo prebuild --platform ios --no-install` and `pod install` succeed.
- [ ] **Step 6: Commit** `feat(mobile): live html renders in the chat with full screen`.
- [ ] **Step 7:** Run the Sol review, triage, fix. Then hand off to Opus for Task 6.4 (see `chain.md`).

### Task 6.4: Simulator and device checks (Opus)

Use the dev backend sandbox (recipe in `handoff.md`) with a fixed test session that holds four renders: a three.js scene from a CDN that rotates on drag and zooms on pinch, a tall page that overflows vertically, a chart using `--chart-1`, and the Section 5 network fixture (`http:`/`ws:` requests to the backend and the LAN, an `https:` CDN script as the positive control). The phone connects over **Tailnet**, as owners use it. Follow the user's device rules (agent-device, `AGENT_DEVICE_IOS_TEAM_ID`, open by bundle id, shut the simulator down after). Install the **dev** variant (`com.bearingkind.taskflow.dev`, next to TestFlight) on the simulator first, then the iPhone 15 Pro and the iPad Pro.

- [ ] **Step 1:** On the iPhone simulator: horizontal drag rotates the scene; a vertical drag on it scrolls the chat; a two-finger pinch on the scene zooms it and doesn't scroll or zoom the chat (if agent-device can't do a two-finger gesture, leave it to the owner and say so); the tall page scrolls inside itself; the network fixture's `http:`/`ws:` requests fail and the CDN script runs (read the page's own on-screen log); expand → full screen → close.
- [ ] **Step 2:** Switch the machine theme on the desktop → the open page recolours without reloading.
- [ ] **Step 3:** Repeat Steps 1–2 on the iPhone 15 Pro and the iPad Pro (iPad in landscape and in a narrow Split View if agent-device can set it; otherwise leave that to the owner).
- [ ] **Step 4:** Screenshots to `reviews/s6/`, results in `handoff.md`. A failure → back to Neon with a failing test.

## Done when

Tests pass, typecheck and lint (config copy) pass, prebuild succeeds, and Task 6.4's checks are recorded.
