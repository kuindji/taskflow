Mobile typechecking and all 44 targeted tests passed, but the iOS history shim can disable recovery before a preview finishes loading. The native image bridge also does unnecessary work proportional to every image on the page. Native device behavior was not tested.

Full review comments:

- [P2] Keep the load watchdog armed through history updates — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/session/html-render/HtmlRenderView.tsx:303-307
  On iOS, the render bootstrap calls `history.replaceState` from the document head to remove the theme fragment. React Native WebView 14.0.1 forwards that call through its history shim as `onLoadEnd` with `navigationType: "other"`, even if the document is still loading. This handler marks the page loaded and cancels the watchdog, so a connection drop after the head arrives can leave a partial preview on screen with no retry. Ignore history-shim events when deciding that the initial load completed, and cover that event sequence in the timeout test.

- [P2] Send only the tapped image across the native bridge — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/session/html-render/HtmlRenderView.tsx:317-321
  When a render contains several inlined images, the injected script serializes every image URL plus a second copy of the tapped URL (`assets/open-image.js`), even though the native handler opens only the tapped image. On a supported page near the 25 MiB render limit, tapping a small image can therefore transfer and parse tens of megabytes of unrelated data. Keep the shared click handling, but have the native bridge send only the tapped image’s `src` and `name`.
