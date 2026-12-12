Changes required: shutdown can leave a Claude descendant running, and data-folder changes can proceed while startup cleanup is unresolved. All 108 focused tests and the backend typecheck passed.

Full review comments:

- [P2] Finish SIGKILL escalation before shutdown returns — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/sdk-session-manager.ts:2481-2488
  If earlier shutdown work leaves less than the POSIX SIGTERM grace period and a Claude descendant ignores SIGTERM, `stopAllSessions()` can return before the stopper sends SIGKILL. The first signal pass has already cleared its barrier, so there is nothing to await while the stopper polls. I reproduced this with a 100 ms remaining budget: the descendant was still running at return, and SIGKILL arrived only later. Backend exit can cancel that escalation; keep it within the teardown wait required by the [shutdown contract](docs/superpowers/specs/2026-12-11-mobile-companion-design.md#L70).

- [P2] Block data-folder changes while startup teardown is unresolved — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/session-lifecycle.ts:1308-1313
  When an unpublished Claude launch fails and its process tree cannot be stopped, the lifecycle retains a teardown retry but removes the launch from `SdkSessionManager`. If no other session is active, the data-folder busy check therefore reports idle and can commit a move or switch before the retained cleanup runs during restart. Include unresolved startup teardowns in the [migration busy check](docs/superpowers/specs/2026-12-11-mobile-companion-design.md#L69).
