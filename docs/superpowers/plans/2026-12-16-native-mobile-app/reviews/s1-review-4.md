The mobile-core typecheck and 114 focused tests passed, but targeted lifecycle checks reproduced a stale 30-second retry delay and a socket closed by a previous wake's probe.

Full review comments:

- [P2] Reset retry backoff after a short wake on an open socket — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile-core/src/mobile-client.ts:695-699
  If the phone reconnects after several failed attempts, then briefly backgrounds before the connection has been stable for 60 seconds, `foreground-probe` sends `SYSTEM_INFO` but leaves the old retry counter intact. I reproduced a successful foreground probe followed by a disconnect that still waited 30 seconds before retrying. Reset the backoff even when the socket is open, as required by the [short-wake contract](docs/superpowers/plans/2026-12-16-native-mobile-app/01-mobile-core.md#L156).

- [P2] Invalidate the wake probe when the app backgrounds again — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile-core/src/mobile-client.ts:680-683
  If the user switches away while a long-wake probe is unanswered and later returns, `background` stops heartbeats but leaves that probe and its deadline armed. I reproduced the second long wake sending no new `SYSTEM_INFO`, then the first probe's deadline closing the socket and rejecting pending requests. Invalidate the old probe on background so the next wake gives the socket the [full three seconds to answer](docs/superpowers/plans/2026-12-16-native-mobile-app/01-mobile-core.md#L171).
