Targeted checks reproduced a failed automatic session launch on a live socket and a stale retry delay after a short wake. The 79 focused tests and both package typechecks passed; the root test preload could not create its temporary directory in the read-only sandbox.

Full review comments:

- [P2] Keep task-launch requests usable when a wake probe is canceled — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile-core/src/mobile-client.ts:685-689
  If the phone backgrounds again during a long-wake probe, clearing `wakeProbe` makes `sendRequest()` reject even though the socket is still open and delivering events. I reproduced a worktree-ready `TASK_UPDATED` putting the flow into `session-launch-failed` without sending `SESSION_CREATE`; the next wake probe succeeded, but the user still had to retry manually. Cancel the probe deadline without disabling requests on the live socket, or defer event delivery until requests are usable again ([task-launch contract](docs/superpowers/plans/2026-12-16-native-mobile-app/01-mobile-core.md#L216)).

- [P3] Reset retry backoff when a short wake restarts the probe — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile-core/src/mobile-client.ts:711-714
  If the phone briefly backgrounds during a long-wake probe, the next `foreground-probe` restarts the probe on the open socket without resetting backoff. After several earlier connection failures, I reproduced a successful short wake followed by a disconnect that waited 30 seconds to retry instead of starting at one second. Reset the backoff in this branch too ([short-wake contract](docs/superpowers/plans/2026-12-16-native-mobile-app/01-mobile-core.md#L156)).
