The resume check can strand a fresh Codex session that recorded an error but never started a native turn. All 120 focused tests passed, as did backend typechecking and lint.

Review comment:

- [P2] Exclude session-level errors when checking for prior Codex turns — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/session-lifecycle.ts:277-281
  If two prompts are submitted to a fresh Codex session and both `turn/start` calls are rejected before creating a native turn, `drainPendingPrompts()` persists a session-level error as an `item.upsert` with `turnId: "session"`. This check counts that error as a prior turn, so after restart the driver refuses to recover from Codex's missing rollout and the session cannot be resumed. A mocked RPC run reproduced the failed resume with only the error and status events in the transcript. Count only turn events or items belonging to a native turn.
