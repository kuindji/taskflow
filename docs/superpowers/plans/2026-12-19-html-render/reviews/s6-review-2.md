Full-screen renders can close as new chat output arrives, and late-loading content can remain clipped in inline renders. The 42 targeted tests and mobile typecheck passed; native behavior was not tested on a device.

Full review comments:

- [P2] Keep the full-screen render outside the virtualized row — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/session/html-render/HtmlRenderRow.tsx:51-53
  If a user expands a render while the agent is still responding, `ChatFeed` can follow new output to the end and move the render row outside LegendList’s buffered range. LegendList can then reuse that container and unmount the row, dismissing the full-screen modal without the user pressing Close. Store the selected render in `ChatFeed` or `SessionScreen` and mount `HtmlRenderScreen` outside the list.

- [P2] Recheck inline overflow when dynamically loaded images finish — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/session/html-render/HtmlRenderView.tsx:49-49
  When an interactive page adds an absolutely positioned image after the initial page load, the DOM mutation can be measured before the image has intrinsic dimensions. Once the image loads, it can increase `scrollHeight` without resizing the root or body, and the image’s `load` event does not reach the non-capturing window listener. The inline WebView then stays non-scrollable and clips the new content, contrary to the [inline scrolling requirement](docs/superpowers/specs/2026-12-19-html-render-design.md#L119). Capture resource `load` events on the document and route them through the existing scheduler.
