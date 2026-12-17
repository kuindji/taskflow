The mobile typecheck and all 30 alert-detector tests passed, but targeted reproductions showed that live foreground alerts can be lost during reconnection and workspace loading.

Full review comments:

- [P2] Preserve CLI completion alerts received during reconnect — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/lib/alert-detector.ts:273-275
  If a CLI turn finishes after the socket reopens but before the `SYSTEM_INFO` handshake returns, the live hook event schedules a waiting alert. The post-handshake `resynced()` then clears the hook status, so the timer drops the alert even though the session is still waiting and the app stayed in the foreground. Invalidate old hook state at the socket boundary without clearing events already received on the new socket. See the [waiting-alert rules](docs/superpowers/plans/2026-12-16-native-mobile-app/07-alerts-release.md#L56-L58).

- [P2] Defer live request alerts until their workspace loads — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/lib/alert-detector.ts:235-238
  If a session starts on the Mac while the phone is disconnected and opens an approval after reconnect but before the workspace list returns, the detector discards the live `openedKind` event because the cached list does not contain the session. The store preserves the pending count, but loading the owner never produces the banner or haptic. Defer the alert decision until the in-flight owner list resolves, then check that the workspace is visible. See the [pending-request alert rule](docs/superpowers/plans/2026-12-16-native-mobile-app/07-alerts-release.md#L54-L55).

- [P3] Make open-source notices available before pairing — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/navigation/RootNavigator.tsx:103-103
  On a fresh install, or after removing the last machine, the root screen shows only the pairing flow. The sole link to the bundled license notices is under Machines, so users must pair with a desktop before they can read them. Add a link from the unpaired screen that opens the same license list without requiring a connection.
