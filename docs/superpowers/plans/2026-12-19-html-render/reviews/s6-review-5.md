Mobile type-checking and all 615 tests in the mobile test run passed. The patch still has defects in viewer gesture handling, inline scrolling, and recovery after a later WebView failure; native device behavior was not verified.

Full review comments:

- [P2] Require a completed tap before opening the image viewer — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/session/html-render/HtmlRenderView.tsx:207-212
  Both touch-down and touch-up authorize the native image viewer, so starting a scroll or pinch inside a render can let the page open the viewer without a tap. Touch-up can also reauthorize the same gesture after touch-down's authorization has been consumed. Grant authorization only after a completed single-finger tap, and clear it on movement, cancellation, or multitouch.

- [P2] Recheck inline overflow after form controls change — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/session/html-render/HtmlRenderView.tsx:50-50
  If a checkbox reveals an absolutely positioned panel through CSS `:checked`, the page's scroll height can grow without a DOM mutation, a resize of either observed box, or a resource load. The WebView then stays non-scrollable and the newly revealed content is cut off. Schedule an overflow check on `input` or `change` as well.

- [P2] Restore automatic recovery after a successful load — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/session/html-render/HtmlRenderView.tsx:236-240
  Once an automatic retry runs, `autoRetriedRef` stays set even if the replacement page loads successfully. If iOS later terminates that healthy WebView's content process, the app shows “Page unavailable” instead of automatically remounting it. Reset the retry budget on a confirmed successful load, while keeping the limit for consecutive failures.
