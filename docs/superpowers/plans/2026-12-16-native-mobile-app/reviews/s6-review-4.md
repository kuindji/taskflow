Changes required: routine tab switches can replace an active chat, reset stop escalation, and re-enable an in-flight response. Mobile typechecking and 228 focused tests passed; simulator behavior was not verified in this review.

Full review comments:

- [P2] Keep the active iPad chat selected when another needs attention — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/workspace/WorkspacePane.tsx:52-53
  When a user opens an iPad workspace without explicitly tapping a session tab, the displayed tab is only a fallback from `activeTabFor`. If another session then needs approval or input, that fallback can change and unmount the chat the user is typing in. Store the fallback as the selection once the workspace opens, and choose another tab only when the selected session disappears, as described in the [workspace selection rules](docs/superpowers/plans/2026-12-16-native-mobile-app/05-sidebar-layout.md#L148-L149).

- [P2] Preserve Force stop when the session view remounts — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/session/Composer.tsx:61-65
  If a user interrupts a stuck turn, switches iPad tabs, and returns to the same running turn, the new composer starts at `NO_STOP`. Force stop disappears even if the original ten-second wait has already elapsed, so the user must send another soft interrupt and wait again. Keep escalation state by session and turn so it follows the [stop-control timing contract](docs/superpowers/plans/2026-12-16-native-mobile-app/06-sessions.md#L144-L149).

- [P2] Keep request submission state across session tab switches — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/session/useSessionController.ts:34-35
  If an approval or answer RPC is still pending when the user switches iPad tabs, returning to the session recreates an empty submit state and re-enables the unresolved card. The user can submit a second response, and a rejection from the original RPC updates only the unmounted controller. Store the in-flight flag and error by session and request so both survive navigation, as required by the [request submission rules](docs/superpowers/plans/2026-12-16-native-mobile-app/06-sessions.md#L223-L227).

- [P2] Block swipe dismissal while a session launch is pending — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/session/NewSessionSheet.tsx:93-101
  The Cancel button is disabled during launch, but an iOS page-sheet dismissal attempt still invokes `onRequestClose`, which closes the sheet unconditionally. The launch keeps running, so its reply can navigate the user away or close a newly opened sheet; reopening also clears the launch ID used to deduplicate retries. Guard the native dismissal path as well as Cancel so the [launch retry contract](docs/superpowers/plans/2026-12-16-native-mobile-app/06-sessions.md#L249-L253) holds.

- [P2] Ignore zero-origin iOS cross-fade keyboard frames — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/session/KeyboardAvoider.tsx:25-27
  With iOS Prefer Cross-Fade Transitions enabled, a keyboard frame can report `screenY: 0`, which React Native's `KeyboardAvoidingView` explicitly handles. This replacement treats that frame as a keyboard covering the whole container and can push the composer and feed out of view. Preserve the cross-fade guard when implementing the [keyboard avoidance requirement](docs/superpowers/plans/2026-12-16-native-mobile-app/06-sessions.md#L237).

- [P2] Show actual activity on the CLI session card — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/session/CliSessionCard.tsx:15-16
  `sessionRowLabel` returns `terminal` for every CLI pill before inspecting its status, so this card looks identical whether the backend reports working, attention, or idle. The sidebar can keep its terminal tag, but the card needs to display the live activity the backend already supplies, as promised by the [CLI card contract](docs/superpowers/plans/2026-12-16-native-mobile-app/06-sessions.md#L244-L247).
