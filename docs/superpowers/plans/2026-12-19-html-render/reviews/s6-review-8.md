Successful iOS WebView loads are treated as failures, and the watchdog can separately abort valid slow transfers. Mobile typechecking and 45 targeted tests passed; the native event mismatch was verified in the installed WebView source and generated Fabric bindings, not on a device.

Full review comments:

- [P1] Recognize successful WebView loads on iOS — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/session/html-render/HtmlRenderView.tsx:307-315
  On iOS Fabric, `react-native-webview` 14.0.1 maps the missing `navigationType` on a real `didFinishNavigation` event to `"other"`. This guard therefore ignores successful loads as well as history updates. The spinner stays visible, and the watchdog eventually replaces a working inline or full-screen preview with “Page unavailable.” Use a completion signal that distinguishes a finished document from a history update, and test the actual Fabric event shape. See the [mobile load-state contract](docs/superpowers/plans/2026-12-19-html-render/s6-mobile.md#L61).

- [P2] Time out stalled loads rather than slow loads — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/session/html-render/HtmlRenderView.tsx:208-216
  The watchdog aborts every navigation still loading after 20 seconds, even when bytes are arriving. A 20 MiB response, within the [25 MiB render limit](packages/shared/src/utils/html-render/constants.ts#L10), takes roughly 34 seconds at 5 Mb/s. On the supported [Tailnet connection](docs/superpowers/plans/2026-12-19-html-render/s6-mobile.md#L96), both attempts can be cut off with “Page unavailable” even though the backend is serving the page normally. Use an inactivity deadline that resets on meaningful load progress.
