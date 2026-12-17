The native composer can issue a stop against a newer turn while it still displays controls for an older one. Workspace typechecking and 383 focused tests passed, but the delayed-resync case reproduced separately.

Full review comments:

- [P2] Disable stop controls during SDK stream resync — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/session/Composer.tsx:53-57
  When backpressure drops SDK events, `SDK_SESSION_RESYNC` starts a new snapshot request inside the SDK store without clearing either flag checked here. I verified with a delayed snapshot that the composer still offers Force stop for the old turn while the backend has moved on to a new one. The interrupt RPC takes a session ID, not a turn ID, so tapping it can stop the newer turn. Gate the controls on the store’s actual sync state, including in-place resyncs, to preserve the [turn-specific stop behavior](docs/superpowers/plans/2026-12-16-native-mobile-app/06-sessions.md#L144-L149).

- [P3] Keep the task draft editable after a definitive rejection — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/sidebar/NewTaskSheet.tsx:588-596
  If the selected project is deleted just before submission, the backend rejects `TASK_CREATE` with `Project not found` before saving anything. The sheet hides that error, locks every field, and offers only a retry against the same deleted project. I verified that `retryCreate()` resends that project and leaves the flow in `create-failed`; the user has to cancel and re-enter the draft. Keep the locked retry for [unconfirmed outcomes](docs/superpowers/plans/2026-12-16-native-mobile-app/02-backend-desktop.md#L115-L120), but show definitive rejections and let the user correct the draft.

- [P3] Handle link taps in native Markdown tables — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/session/AssistantText.tsx:33-40
  Tapping an HTTPS link inside an assistant’s Markdown table does nothing. The vendored renderer’s iOS table grid forwards the tap through `onLinkPress` rather than opening the URL, and `ThemedMarkdown` supplies no handler. Handle web links explicitly so users can open references without copying them out of the chat.

- [P3] Reapply the machine theme after a successful sidebar retry — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/sidebar/SidebarScreen.tsx:100-103
  If `SETTINGS_GET` fails during the first load but the socket stays open, tapping Try again can load the correct settings and clear the error while leaving the app on the default or previous machine’s theme. This retry calls `loadInitialData()` directly, bypassing the provider path that updates the selected theme and fetches imported theme records. Route sidebar retries through the same [data and theme reload](docs/superpowers/plans/2026-12-16-native-mobile-app/04-connection.md#L174) used on connect.
