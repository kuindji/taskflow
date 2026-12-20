The mobile bridge lets render content open a native modal without user consent. The focused tests and mobile typecheck passed, but native behavior was not verified on a device.

Review comment:

- [P2] Require a user tap before opening the native image viewer — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/session/html-render/HtmlRenderView.tsx:247-256
  A render can open Taskflow’s full-screen image viewer as soon as the row loads, without a tap. The injected image listener checks `event.isTrusted`, but the native message handler accepts any matching message from the page and calls `openViewer`, which can also replace an already-open image. Require native confirmation or verify the tap through a bridge the page cannot impersonate, consistent with the [HTML render anti-hijacking requirement](docs/superpowers/specs/2026-12-19-html-render-design.md#L40).
