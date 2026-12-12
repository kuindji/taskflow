Changes required: POSIX shutdown can leave a Claude descendant running. The backend typecheck passed, and an in-memory fixture confirmed the shutdown failure; the sandbox prevented a full test run.

Review comment:

- [P2] Wait for SIGKILL escalation on POSIX shutdown — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/process-stopper.ts:145-146
  `createPosixProcessOps()` declares `singlePhaseForce: true`, but its first pass sends SIGTERM, not SIGKILL. If the shutdown budget expires during the grace period and a Claude descendant ignores SIGTERM, the driver has no escalation barrier to wait on, so the backend can exit before sending SIGKILL. A fixture using the production POSIX adapter reproduced this: the descendant was still alive when `stopAllSessions(100)` returned. Remove the POSIX flag so shutdown waits for escalation as required by the [shutdown contract](docs/superpowers/specs/2026-12-11-mobile-companion-design.md#L70).
