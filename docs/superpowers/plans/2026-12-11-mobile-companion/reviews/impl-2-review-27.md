The backend typecheck and 88 focused tests passed, but in-memory checks reproduced stale tool status after interrupt and after a successful shutdown retry. A failed startup cleanup can also keep data-folder changes blocked after the failure becomes recoverable.

Full review comments:

- [P2] Settle foreground tool items when a turn is interrupted — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/claude-driver.ts:2849-2855
  If the user clicks Interrupt after Claude streams a Bash tool block but before it returns a tool result, `handleResultMessage()` marks the turn interrupted without updating the command. An in-memory replay of `aborted_streaming` left the command marked `running` even though the turn had ended. Settle unfinished foreground items for that turn without changing background tasks that are still running.

- [P2] Preserve final transcript events across shutdown retries — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/sdk-session-manager.ts:2389-2395
  If the first Claude process-tree stop fails transiently during shutdown, `stopSession()` marks the session closed before retrying. The retry can stop the process, but `handleDriverEvent()` then drops the final updates. With a fake stopper that failed once and succeeded on retry, the durable transcript still showed Bash as `running`. Keep final-event ingestion open until teardown succeeds, while continuing to reject client mutations, so shutdown can drain those updates as required by the [SDK shutdown contract](docs/superpowers/specs/2026-12-11-mobile-companion-design.md#L70).

- [P2] Retry startup cleanup before counting active sessions — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/index.ts:492-493
  When an SDK launch is rolled back after registration and its first teardown fails, `stopSession()` retains the unpublished entry in `liveSessions`. The data-folder busy check counts that entry and returns before calling `recheckUnresolvedStartupTeardowns()`, so retrying the move still reports a running session even after cleanup could succeed. Retry retained cleanup before counting active sessions, then apply the [migration busy check](docs/superpowers/specs/2026-12-11-mobile-companion-design.md#L69) to the remaining entries.
