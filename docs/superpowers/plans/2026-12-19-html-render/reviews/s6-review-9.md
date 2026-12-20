The load watchdog can discard a usable render, and the new overflow test has a reproduced intermittent failure. Mobile typechecking passed; native iOS behavior was reviewed from source, not verified on a device.

Full review comments:

- [P2] Keep usable renders open when a subresource stalls — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/session/html-render/HtmlRenderView.tsx:215-220
  If the main HTML finishes rendering but a nonessential CDN image or iframe stalls, WKWebView can leave `onLoadEnd` pending without reporting advancing progress. After 20 seconds the watchdog unmounts the usable page, discards any interaction state, and may show “Page unavailable” after the retry. Use a separate main-document readiness signal so the watchdog can recover incomplete HTML loads without tearing down pages that are already usable. External CDN resources are part of the [mobile verification plan](docs/superpowers/plans/2026-12-19-html-render/s6-mobile.md#L96).

- [P2] Make the overflow test wait for the report it asserts — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/session/html-render/HtmlRender.test.tsx:909-916
  The test waits for a zero-delay timer and two animation frames, but that does not guarantee the Happy DOM mutation observer has produced the next overflow report. In 150 isolated reruns, seven failed because the assertions read the previous `y: true` report after resetting the height. Drive the observer and animation-frame callbacks explicitly, or await the expected report with a deadline, so the test fails only when the behavior is wrong.
