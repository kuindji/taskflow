The mobile typecheck and all 163 focused tests passed. Targeted controller checks reproduced premature online status and persistence failures that can lose saved pairings or leave the UI out of sync with the Keychain.

Full review comments:

- [P2] Retry failed Keychain reads before saving pairings — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/native/secure-store.ts:12-15
  If the Keychain read fails temporarily at startup, `loadSavedMachines()` returns an empty list and the controller caches it for the rest of the launch. Once the Keychain is available again, pairing another Mac overwrites the stored list with just that Mac, losing every previous pairing. Distinguish a failed read from a missing entry and require a successful read before exchanging a code or replacing the [saved-machine list](docs/superpowers/specs/2026-12-16-native-mobile-app-design.md#L139-L142).

- [P2] Commit machine removal before changing screens — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/lib/connection-controller.ts:513-515
  If saving the removal of the only Mac fails, `remove()` restores its list entry but leaves Home on the pairing screen, which has no Machines button to retry the removal. With a fallback Mac, the separate fallback write can succeed after the first write fails, leaving the restored entry visible even though it was deleted from the Keychain. Save the deletion and fallback selection together, then change screens on success or keep Machines accessible on failure.

- [P2] Keep retry offline until the new protocol check passes — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/lib/connection-controller.ts:378-384
  When an unreachable Mac's replacement socket opens, `gateOpen` still reflects the previous socket. The status handler publishes `connected` before the reconnect handler starts the new `SYSTEM_INFO` check. With that response delayed or lost, Home hides the warning and labels cached projects online while feature requests fail with `not ready`. Keep the retry state until the replacement socket passes the [protocol check](docs/superpowers/plans/2026-12-16-native-mobile-app/04-connection.md#L142-L143).

- [P2] Keep preference write failures from rolling back pairing — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/connection/app-connection.ts:62-64
  If the Keychain write succeeds but AsyncStorage rejects the `lastUsedId` write, `Promise.all` reports a save failure. The controller then removes the new pairing from memory and asks for another one-time code, even though the token is already on disk and the Mac can reappear on relaunch. Treat the Keychain write as the commit and handle the [plain last-used preference](docs/superpowers/specs/2026-12-16-native-mobile-app-design.md#L139-L142) separately.
