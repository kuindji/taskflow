Backend and Electron typechecks, lint, and all 96 focused tests passed. Separate process-table fixtures reproduced two teardown defects: signaling an unrelated process and reporting success while a worker was still running.

Full review comments:

- [P1] Expand the stop tree only from verified process identities — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/process-stopper.ts:324-330
  If a captured PID is reused before a stop retry, `runningCaptured()` rejects the replacement itself but still traverses its children because `allKnownPids` contains the old PID. A process-table fixture confirmed that retrying a Claude stop signaled an unrelated replacement process’s child. Expand the tree only from identities verified against the current snapshot so teardown stays within the [recorded Claude process tree](docs/superpowers/plans/2026-12-11-mobile-companion/02-driver-claude-sdk.md#L26-L29).

- [P2] Keep newly found descendants in subsequent stop polls — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/process-stopper.ts:363-366
  If a worker starts between the initial process snapshot and teardown, the first grace-period poll can discover it, but the next poll still checks the original `entries`. The worker is also excluded from rediscovery because its PID is already in `allKnownPids`. A process-table fixture confirmed that the stopper returned `stopped` without signaling the surviving worker, violating the [full-tree teardown requirement](docs/superpowers/plans/2026-12-11-mobile-companion/02-driver-claude-sdk.md#L26-L29). Carry newly discovered identities into subsequent polls and escalation.
