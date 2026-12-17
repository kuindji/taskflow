Removal can report a successful sign-out while leaving a replacement session authorized, and a failed protocol check can leave the app stuck without a retry action. All 177 focused tests and both mobile package typechecks passed, but separate checks reproduced these failures.

Full review comments:

- [P2] Revoke the replacement token when removing a re-paired Mac — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/lib/connection-controller.ts:596-602
  If the owner removes the active Mac while its re-pairing save is pending, the saved entry holds the new token but the live client still holds the old one. `remove()` signs out only the live client, then reports success even though the new session remains authorized on the Mac. I reproduced this with a delayed save. Revoke the token being deleted as well as any different token held by the live client before reporting a confirmed sign-out ([removal check](docs/superpowers/plans/2026-12-16-native-mobile-app/04-connection.md#L202)).

- [P2] Recover when the protocol handshake fails on an open socket — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/lib/connection-controller.ts:285-289
  If the WebSocket opens but the first `SYSTEM_INFO` request fails without closing it, `runGate()` returns with the protocol gate closed and the unreachable timer already stopped. I confirmed that a later successful heartbeat leaves Home stuck on “Connecting…” with no Try Again button. Keep the timeout active until the protocol check passes, and retry a failed check even if the socket remains open ([connection timeout contract](docs/superpowers/plans/2026-12-16-native-mobile-app/04-connection.md#L128-L132)).

- [P3] Restore the startup machine when removal fails — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/lib/connection-controller.ts:578-584
  When removing the current Mac fails to save, the rollback restores its entry but leaves `lastUsedId` pointing at the fallback Mac. I confirmed that if the rollback write succeeds, the app reports that removal failed and stays on the original Mac, but opens the fallback on the next launch. Restore the previous preference if no newer switch has superseded it ([startup contract](docs/superpowers/plans/2026-12-16-native-mobile-app/04-connection.md#L3)).
