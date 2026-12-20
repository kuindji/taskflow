All 524 mobile tests and the mobile typecheck passed. Code inspection still found a native URL handoff that bypasses the web-only policy, plus landscape and inline scrolling defects not covered by the mocked tests.

Full review comments:

- [P2] Block non-web URLs before WebView hands them to iOS — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/session/html-render/HtmlRenderView.tsx:215-221
  When a render navigates to a non-HTTP(S) URL outside a popup, `react-native-webview` checks its default origin whitelist before calling `onShouldStartLoadWithRequest`. For an unlisted URL, it calls `Linking.openURL` if iOS reports a handler, bypassing both the top-frame check and `webLinkUrl`. Route navigation through Taskflow's policy without the library's automatic URL handoff so non-web schemes stay inert.

- [P2] Let full-screen renders rotate on iPhone — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/session/html-render/HtmlRenderScreen.tsx:31-35
  The app supports landscape, but React Native's full-screen `Modal` defaults to portrait on iPhone when `supportedOrientations` is omitted. Users who expand a wide chart can't rotate the expanded view to get more space. Set the modal's supported orientations to match the app and apply horizontal safe-area insets so the page and Close button stay clear of the notch.

- [P2] Recheck inline overflow when page content changes — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/session/html-render/HtmlRenderView.tsx:45-45
  If a page initially fits and later reveals out-of-flow content, such as an absolutely positioned details panel below the fold, its scroll height can grow without resizing `html`, `body`, or the window. None of the registered observers fires in that case, so the inline WebView keeps scrolling disabled and the new content is clipped until the user expands the page. Recheck scroll extents after content changes, not just when the root boxes resize.
