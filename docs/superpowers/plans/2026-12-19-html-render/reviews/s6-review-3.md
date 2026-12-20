The full-screen preview is dismissed when a supported rotation or resize replaces the chat layout. Mobile typechecking passed, and the mobile and session-ui suites reported 831 passing tests; the full repository suite was blocked by the read-only sandbox.

Review comment:

- [P2] Keep the full-screen preview open across layout changes — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/session/ChatFeed.tsx:228-232
  On a large iPhone, rotating an expanded preview from portrait to landscape crosses the 700-point layout breakpoint. `SessionRoute` then moves the chat into the split pane and pops the original route, unmounting the `ChatFeed` that owns the modal and losing the live WebView state. Narrowing an iPad Split View can likewise unmount the pane. Host the preview above the stack/split transition so it stays open for the same session. See the [adaptive layout contract](docs/superpowers/specs/2026-12-16-native-mobile-app-design.md#L174-L178).
