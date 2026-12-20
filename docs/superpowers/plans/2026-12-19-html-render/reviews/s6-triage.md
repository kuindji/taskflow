# Section 6 Review Triage

## Round 1 (`s6-review-1.md`, head `ed578e92`)

1. **[P2] Block non-web URLs before WebView hands them to iOS (`HtmlRenderView.tsx`) — Confirmed.**
   - Verified in `packages/mobile/node_modules/react-native-webview/lib/WebViewShared.js`: `createOnShouldStartLoadWithRequest` checks `originWhitelist` (`['http://*', 'https://*']` by default) *before* calling `onShouldStartLoadWithRequest`, and calls `Linking.canOpenURL` → `Linking.openURL` for any URL that fails the whitelist. A non-HTTP(S) navigation (e.g. `taskflow://pair`, `tel:`, `mailto:`) therefore bypassed `onShouldStartLoadWithRequest` and `webLinkUrl`.
   - Fix: pass `originWhitelist={["*"]}` so every navigation routes through `onShouldStartLoadWithRequest` without automatic `Linking.openURL`, allow top-frame loads only for the same URL ignoring the fragment, and restrict subframes to safe web/inline schemes (`/^(?:https?:|data:|blob:|about:)/i`). Record this deliberate deviation from `s6-mobile.md`'s default-`originWhitelist` note in `handoff.md` (required to meet the spec's Anti-goal and Security rule).

2. **[P2] Let full-screen renders rotate on iPhone (`HtmlRenderScreen.tsx`) — Confirmed.**
   - Verified in `packages/mobile/ios/Taskflow/Info.plist`: the app supports portrait, portrait-upside-down, landscape-left, and landscape-right, while React Native's `Modal` defaults to portrait on iPhone when `supportedOrientations` is omitted. `HtmlRenderScreen` also applied only top/bottom safe-area insets.
   - Fix: pass `supportedOrientations={["portrait", "portrait-upside-down", "landscape", "landscape-left", "landscape-right"]}` to `Modal` and apply `paddingLeft: insets.left` and `paddingRight: insets.right` on the full-screen root view (and account for horizontal insets in the initial width fallback before `onLayout`).

3. **[P2] Recheck inline overflow when page content changes (`HtmlRenderView.tsx`) — Confirmed.**
   - Verified in `OVERFLOW_SCRIPT`: only `ResizeObserver` on `documentElement`/`body` and `window.resize` triggered `report()`. Out-of-flow content (such as an absolutely positioned panel revealed below the fold) increases `scrollHeight` without changing `documentElement`/`body` box dimensions, leaving `scrollEnabled` false.
   - Fix: add a `MutationObserver` on `document.documentElement` (`childList`, `subtree`, `attributes`, `characterData`) plus `window.load` coalesced through `requestAnimationFrame` (falling back to immediate `report()` when `requestAnimationFrame` is absent) so scroll extents are rechecked whenever page content changes.

## Round 2 (`s6-review-2.md`, head `abf5cdb3`)

1. **[P2] Keep the full-screen render outside the virtualized row (`HtmlRenderRow.tsx`, `ChatFeed.tsx`) — Confirmed.**
   - Verified: `HtmlRenderRow` held local `expanded` state and mounted `HtmlRenderScreen` inside the LegendList row. If streaming output scrolls the row out of LegendList's buffered window and recycles/unmounts it, the open full-screen modal unmounts unexpectedly.
   - Fix: lift `expandedRender` state to `ChatFeed` (outside `<LegendList>`), pass `onExpand={setExpandedRender}` to `HtmlRenderRow`, and mount `<HtmlRenderScreen>` as a sibling of `<LegendList>` (resetting if `sessionKey` changes).

2. **[P2] Recheck inline overflow when dynamically loaded images finish (`HtmlRenderView.tsx`) — Confirmed.**
   - Verified: `load` events on `<img>` do not bubble, so `window.addEventListener("load", schedule)` does not observe late-loading images inserted into the DOM after initial load.
   - Fix: add `document.addEventListener("load", schedule, true)` (capture phase) in `OVERFLOW_SCRIPT` to route resource `load` events through `schedule`.

## Round 3 (`s6-review-3.md`, head `039cefab`)

1. **[P2] Keep the full-screen preview open across layout changes (`ChatFeed.tsx`, `App.tsx`, `app-connection.ts`) — Confirmed.**
   - Verified in `RootNavigator.tsx` (`SessionRoute`) and `HomeSplit.tsx`: crossing the 700 pt `isRegularWidth` breakpoint (e.g. rotating an iPhone to landscape or narrowing an iPad Split View) pops `SessionRoute` or unmounts `WorkspacePane`, unmounting `ChatFeed` and dismissing any `HtmlRenderScreen` mounted inside it.
   - Fix: move full-screen HTML render state into a module store (`fullscreen-render-store.ts`) and host `HtmlRenderScreen` inside `HtmlRenderFullscreenHost` in `App.tsx` above `NavigationContainer` (wrapped in `MediaProvider` so the ref-counted media cache stays warm across the route/pane transition). Close it on machine reset (`resetStores` / transport change) and on `SESSION_EXITED` for that session.

## Round 4 (`s6-review-4.md`, head `09b6f7aa`)

1. **[P2] Require a user tap before opening the native image viewer (`HtmlRenderView.tsx`) — Confirmed.**
   - Verified: `HtmlRenderView`'s `onMessage` accepted any `open-image` JSON-RPC message with a `data:image/*` URI and immediately called `media?.openViewer([item], 0)`, allowing page JS to forge an image viewer popup on load or from a timer without user interaction (and replace an already-open viewer).
   - Fix: gate `open-image` handling on native user activation recorded via passive `onTouchStart` / `onTouchEnd` listeners on `HtmlRenderView`'s container `View` (within a 1000 ms window, consumed on use so one tap can open at most one viewer and unsolicited/stale messages are ignored). Record a check in `handoff.md` for Task 6.4 to verify an image tap inside a render opens the native viewer on iOS.

## Round 5 (`s6-review-5.md`, head `06b485b8`)

1. **[P2] Require a completed tap before opening the image viewer (`HtmlRenderView.tsx`) — Confirmed.**
   - Verified: recording activation on both `onTouchStart` and `onTouchEnd` allowed drags/scrolls/pinches to arm the viewer and allowed touch-up to re-arm after touch-down was consumed.
   - Fix: track a single-finger tap candidate across `onTouchStart` / `onTouchMove` / `onTouchCancel` / `onTouchEnd` (≤ 12 pt movement, single touch only; cleared on move > 12 pt, cancel, or multitouch) and arm `lastTapAtRef` only on a completed tap in `onTouchEnd`.

2. **[P2] Recheck inline overflow after form controls change (`HtmlRenderView.tsx`) — Confirmed.**
   - Verified: CSS `:checked` (and `<details>` toggle) can reveal out-of-flow content without triggering DOM attribute mutations, box resizes, or `load`.
   - Fix: add capturing `input`, `change`, and `toggle` listeners on `document` in `OVERFLOW_SCRIPT` routed through `schedule`.

3. **[P2] Restore automatic recovery after a successful load (`HtmlRenderView.tsx`) — Confirmed.**
   - Verified: `autoRetriedRef` stayed `true` permanently after a recovered WebView finished loading cleanly, preventing automatic recovery on a subsequent content-process termination.
   - Fix: reset `autoRetriedRef.current = false` inside a confirmed clean `onLoadEnd` (where `erroredKeyRef.current !== renderKey && !recoveringRef.current`), keeping the 1-retry limit for consecutive failures.

## Round 6 (`s6-review-6.md`, head `aaa2f95c`)

1. **[P2] Recover when iOS loses the connection mid-load (`HtmlRenderView.tsx`) — Confirmed.**
   - Verified in `packages/mobile/node_modules/react-native-webview/apple/RNCWebViewImpl.m`: only `didFailProvisionalNavigation` is implemented; `didFailNavigation` is absent, so a dropped connection after HTTP response headers leaves the WebView stuck loading with no `onError` or `onLoadEnd`.
   - Fix: add a per-attempt load timeout (`LOAD_TIMEOUT_MS = 20_000`, cleared on `onLoadEnd`, failure, recovery, or unmount) that enters the existing `handleWebViewFailure` retry → `"Page unavailable"` flow.

2. **[P2] Recheck inline overflow after CSS transitions (`HtmlRenderView.tsx`) — Confirmed.**
   - Verified: a CSS transition/animation that expands an out-of-flow panel past the viewport finishes after the initial class/style mutation without firing `ResizeObserver` on `html`/`body`.
   - Fix: add capturing `transitionend` and `animationend` listeners on `document` in `OVERFLOW_SCRIPT` routed through `schedule`.

## Round 7 (`s6-review-7.md`, head `1f61f930`)

1. **[P2] Keep the load watchdog armed through history updates (`HtmlRenderView.tsx`) — Confirmed.**
   - Verified in `packages/mobile/node_modules/react-native-webview/apple/RNCWebViewImpl.m:792-797, 1862-1877`: `ReactNativeHistoryShim` intercepts `history.replaceState` (called by `bootstrap.js` in `<head>`) and invokes `_onLoadingFinish` with `navigationType: "other"` (and `loading: true` while still loading), whereas real `didFinishNavigation` invokes `_onLoadingFinish` with `loading: false` and no `navigationType`.
   - Fix: ignore `onLoadEnd` events where `nativeEvent.loading === true` or `nativeEvent.navigationType` is `"other"` or `"backforward"` so the watchdog stays armed until real navigation completion.

2. **[P2] Send only the tapped image across the native bridge (`assets/open-image.js`, `assets/native-open-image.js`, `assets.generated.ts`) — Confirmed.**
   - Verified: `native-open-image.js` forwarded `open-image.js`'s full `params.images` array (every `<img>` on the page plus a second copy of the clicked image), even though `readHtmlRenderImageRequest` reads only `src` and `name`.
   - Fix: add `listenForTappedImage` in `assets/open-image.js`, use it in `assets/native-open-image.js` (also guarding `window.ReactNativeWebView`), and regenerate `assets.generated.ts` via `bun run html-render:generate`.

## Round 8 (`s6-review-8.md`, head `9590d3e1`)

1. **[P1] Recognize successful WebView loads on iOS (`HtmlRenderView.tsx`) — Confirmed.**
   - Verified in `packages/mobile/node_modules/react-native-webview/apple/RNCWebView.mm:162-177`: Fabric maps a missing `navigationType` on real `didFinishNavigation` (`_onLoadingFinish`) to `"other"`, so checking `navigationType === "other"` ignored every real iOS Fabric load. Real `didFinishNavigation` has `loading: false`, whereas `ReactNativeHistoryShim` during `<head>` `history.replaceState` has `loading: true`.
   - Fix: gate `onLoadEnd` on `event?.nativeEvent?.loading === true` only (never rejecting `navigationType: "other"` when `loading: false`), and add a Fabric-shape test `{ nativeEvent: { loading: false, navigationType: "other" } }`.

2. **[P2] Time out stalled loads rather than slow loads (`HtmlRenderView.tsx`) — Confirmed.**
   - Verified: a fixed 20 s timer aborted valid large (up to 25 MiB) renders transferring steadily over Tailnet.
   - Fix: turn the watchdog into a 20 s inactivity deadline that resets whenever `onLoadProgress` reports strictly advancing `nativeEvent.progress`.

## Round 9 (`s6-review-9.md`, head `3de3a879`) — P1 closed, two P2s fixed

1. **[P2] Keep usable renders open when a subresource stalls (`HtmlRenderView.tsx`) — Confirmed.**
   - Verified: if the HTML document finishes parsing (`DOMContentLoaded`) and becomes interactive while a nonessential CDN subresource stalls `didFinishNavigation`, `onLoadEnd` stays pending and the 20 s inactivity watchdog would tear down the usable page.
   - Fix: inject a tiny `DOMContentLoaded` notifier via `injectedJavaScriptBeforeContentLoaded` (`taskflow-html-render-dom-ready`); when `onMessage` receives it, disarm the load watchdog (and mark `domReadyRef.current = true`) so incomplete HTML transfers still recover while usable pages stay open.

2. **[P2] Make the overflow test wait for the report it asserts (`HtmlRender.test.tsx`) — Confirmed.**
   - Verified: `setTimeout(0)` + 2 `requestAnimationFrame`s could still race Happy DOM's `MutationObserver` delivery under load.
   - Fix: trigger a callback on `ReactNativeWebView.postMessage` and await the expected overflow payload with a bounded deadline; verified with repeated runs.

Review loop closed after round 9 (zero open P0/P1; round 8 ceiling reached). Ready for Task 6.4 on simulator and devices.
