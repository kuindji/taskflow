Interrupted iOS loads can get stuck without a retry, and animated content can become unreachable in inline previews. The mobile suite and affected typechecks passed; device behavior was not tested.

Full review comments:

- [P2] Recover when iOS loses the connection mid-load — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/session/html-render/HtmlRenderView.tsx:295-298
  If the connection drops after WKWebView starts receiving the HTML body, WebKit reports a committed navigation failure. The installed `react-native-webview` 14.0.1 forwards provisional failures but does not implement `didFailNavigation`, so none of these handlers starts recovery. The preview can remain partial or stuck loading without offering Retry. Forward committed failures to the existing handler, or add a per-attempt deadline that enters the [documented retry flow](docs/superpowers/plans/2026-12-19-html-render/s6-mobile.md#L61).

- [P2] Recheck inline overflow after CSS transitions — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/session/html-render/HtmlRenderView.tsx:52-52
  When a click expands an absolutely positioned panel through a CSS transition, the class mutation can trigger a measurement before the panel extends past the viewport. The transition changes `scrollHeight` without resizing `body` or `documentElement`, so no later check enables scrolling and the bottom of the panel remains inaccessible inline. Schedule a check on `transitionend` to preserve the [inline overflow behavior](docs/superpowers/specs/2026-12-19-html-render-design.md#L119).
