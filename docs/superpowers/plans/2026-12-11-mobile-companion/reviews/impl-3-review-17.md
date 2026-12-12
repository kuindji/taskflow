Changes required: targeted reproductions showed duplicate transcript entries and repeated process scans during an approval wait. All 116 focused tests, the backend typecheck, and lint on the changed TypeScript files passed.

Full review comments:

- [P2] Preserve prompt deduplication until turn/start settles — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/codex-driver.ts:1603-1605
  If Codex sends the `turn/start` reply, native user message, and `turn/completed` in one stdout chunk, the transport processes all three before `dispatchTurn()` resumes. Completion evicts the native message ID, so the fallback emits the same prompt under a second ID and both messages are persisted. I reproduced this with the real stdio transport and a mock child. Keep the deduplication entry until the outstanding `turn/start` reply has been handled.

- [P2] Do not track approved checkpoints as running commands — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/codex-driver.ts:2743-2746
  Approving a `humanCommand` checkpoint adds its ID to `runningToolItemIds`, even though the [Codex schema](packages/backend/src/services/sdk/__tests__/fixtures/codex-schemas.json#L3795-L3797) says this checkpoint does not start a command item. If the same turn then pauses on another approval, the stale ID keeps process-table polling active while the session is unattended. A mock reproduced four extra captures in 1.6 seconds without any tool starting. Start periodic polling only for actual tool execution.
