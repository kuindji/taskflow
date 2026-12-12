All 112 focused tests and the backend typecheck passed. Targeted mocks still reproduced shutdown returning before teardown starts and a transport failure being reported as a completed turn.

Full review comments:

- [P2] Keep shutdown waiting while Codex teardown is queued — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/jsonrpc-stdio.ts:1295-1304
  If a live descendant snapshot is still running when the remaining shutdown budget expires, `stopRecordedProcessTree()` can spend 250 ms waiting for it before registering a discovery barrier. In a timed mock, `waitForPendingSignals()` returned after the 100 ms budget with `hasPendingSignals()` false and no stop operation started. The backend can exit in that gap and leave Codex or its tools running, contrary to the [SDK process-tree requirement](docs/superpowers/specs/2026-12-11-mobile-companion-design.md#L147). Register the barrier before waiting for the snapshot.

- [P2] Mark unfinished turns failed when the transport fails — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/codex-driver.ts:2237-2240
  If the transport fails mid-turn but Codex exits with code 0 during cleanup, the exit callback marks the unfinished turn `completed` even though `info.error` identifies a transport failure. A mock using the real transport reproduced this after an oversized frame: the SDK emitted a successful turn status alongside the framing error. Treat a transport diagnostic as failure regardless of the child’s exit code.

- [P2] Back off process scans while Codex waits for approval — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/codex-driver.ts:993-998
  A pre-execution approval keeps `activeTurnId` set even when no tool is running and no frames are arriving. The driver still attempted four descendant snapshots in 2.2 seconds in that state. Each real snapshot starts a PID query and a system-wide process enumeration, both through PowerShell on Windows, so a prompt left unattended can keep spawning process-table queries for hours. Back off polling during approval waits when no other tool is running.

- [P2] Evict completed turns from the driver’s item cache — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/codex-driver.ts:1631-1634
  The driver never removes completed items from `activeItemsById`, so every turn completion copies and scans the full session history, including old command output, diffs, and tool results. A mock whose event consumer discarded all items still retained 64 MiB of completed output after 32 turns. Evict each turn’s cached payloads after its final events are emitted; `SdkSessionManager` already owns the transcript.
