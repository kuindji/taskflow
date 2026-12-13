Workspace auto-approval can miss patch targets, and SDK log compaction can stall the backend during long turns. Backend typechecking passed; 72 focused ACP tests passed with the preload disabled, while three were blocked by the read-only sandbox.

Full review comments:

- [P1] Verify targets in ACP diff patches before auto-approving edits — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/workspace-guard.ts:369-380
  When workspace auto-approval is enabled and an ACP v2 edit includes a `content[].patch` with targets missing from its `changes` array, the guard checks only the listed changes. An in-memory check with a two-file patch returned just one target, so the driver can approve the edit without verifying the other file. Include patch targets in the check, or require confirmation when the patch and structured changes cannot be reconciled. [ACP approval contract](docs/superpowers/plans/2026-12-11-mobile-companion/04-driver-acp.md#L44-L46)

- [P2] Index turn completions once per log compaction — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/task-store.ts:1479-1483
  When a long-running turn crosses the SDK log limit, trimming each line to make room for checkpoints can rescan almost the entire 24 MiB retained tail for a completion that has not happened yet. This work runs synchronously on the backend event loop. A synthetic 33 MiB transcript took 2.47 seconds to compact with the turn active, versus 24 ms with it already completed. Index completion positions once rather than rescanning after each dropped line.

- [P3] Retain live cost checkpoints when a completed turn survives compaction — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/task-store.ts:1507-1512
  If `turn.completed` triggers compaction and the backend stops before the following `session.usage` write, compaction drops the live cumulative cost even though the completion record carries only token counts. At the production log limit, an in-memory replay recovered $2.00 before compaction and $1.00 after it, with the same token count. Retain the live checkpoint in turn order so recovery can preserve its cost without adding the turn twice. [Usage recovery decision](docs/superpowers/plans/2026-12-11-mobile-companion/reviews/impl-4-triage.md#L391)

- [P3] Report edits to empty files as edits, not creations — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-protocol.ts:999-1005
  When an ACP v1 peer reports `oldText: ""` for an existing empty file, the codec emits `operation: "create"`, so the transcript incorrectly says the agent created the file. The codec already distinguishes missing text from an empty string; use that distinction when inferring the operation.
