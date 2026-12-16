Focused tests, lint, and typechecks passed, but two deterministic lifecycle checks reproduced connection failures: a successful wake probe could be undone by an old heartbeat deadline, and a network change could leave the client stuck without a retry scheduled.

Full review comments:

- [P2] Cancel the old heartbeat watchdog before probing on wake — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile-core/src/mobile-client.ts:624-626
  If a heartbeat is in flight when the phone backgrounds, `stopHeartbeat()` leaves that heartbeat’s deadline armed. I reproduced a long wake where the new `SYSTEM_INFO` probe succeeded and restored `connected`, but the old deadline then closed the healthy socket and rejected pending RPCs. Cancel or invalidate the in-flight heartbeat when the wake probe takes over so its result determines whether to reconnect ([mobile core plan](docs/superpowers/plans/2026-12-16-native-mobile-app/01-mobile-core.md#L158-L171)).

- [P2] Preserve a redial requested as a reconnect attempt opens — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile-core/src/mobile-client.ts:319-326
  If `network-changed` arrives just after a policy-driven socket opens but before the policy processes that success, `redialNow()` closes the socket and queues a wake. The policy then clears both `needed` and `wake` when it processes the old success. I reproduced the client staying in `reconnecting` with no socket or retry timer. Preserve the queued redial when a network change has already retired the successful socket ([mobile core plan](docs/superpowers/plans/2026-12-16-native-mobile-app/01-mobile-core.md#L172)).
