Changes required: targeted checks reproduced delayed recovery after a short wake and a missing reconnect notification after an explicit retry. Workspace typechecks and 115 focused tests passed; the root test preload was blocked by the read-only sandbox.

Full review comments:

- [P2] Redial a stalled first connection on a short wake — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile-core/src/mobile-client.ts:710-710
  If the app briefly backgrounds while its first WebSocket handshake is stalled, `foreground-probe` returns early because the status is still `connecting`. In a fake-clock check, waking at 3 seconds left the original socket in place until the next dial at 11 seconds. Handle `connecting` like a stalled reconnect so a short wake can recover immediately ([short-wake contract](docs/superpowers/plans/2026-12-16-native-mobile-app/01-mobile-core.md#L155-L158)).

- [P2] Notify reconnect listeners when the first manual retry succeeds — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile-core/src/mobile-client.ts:411-412
  If the first connection stalls and the user taps Try Again, the replacement socket can open and report `connected` without firing `onReconnect`: `hasConnectedBefore` is still false. I reproduced a successful retry with zero reconnect callbacks. This skips the resync hook promised by the [connection controller contract](docs/superpowers/plans/2026-12-16-native-mobile-app/04-connection.md#L156). Track explicit retries separately from ordinary first opens so the successful retry notifies listeners exactly once.
