Force stop can target a newer turn before the mobile session resyncs. Mobile typechecking and 325 focused tests passed; simulator behavior was not verified.

Review comment:

- [P2] Disable Force stop until the session resync finishes — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/session/Composer.tsx:53-55
  If an iPad user interrupts a turn, switches tabs, and returns after a queued turn has started, the composer can still offer Force stop for the old turn while the subscription catches up. I reproduced this with a delayed reply: the store remained `ready` and the composer returned `force-stop` until the new turn arrived. Because the interrupt RPC carries no turn ID, tapping it can stop the newer turn. Gate the stop control on completion of the current sync rather than the cached `ready` state. See the [turn-specific stop rule](docs/superpowers/plans/2026-12-16-native-mobile-app/06-sessions.md#L144-L149).
