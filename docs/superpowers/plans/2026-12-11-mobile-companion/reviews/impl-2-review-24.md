Closing an active Claude session can leave child processes running, and `/clear` leaves the displayed transcript out of sync with Claude’s context. Backend typechecking and lint passed; sandbox restrictions prevented a full test run.

Full review comments:

- [P1] Keep the SDK stream open until process-tree capture completes — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/claude-driver.ts:3069-3071
  Closing a Claude session while it is streaming can orphan its subprocesses. `close()` sets `closing` before process discovery finishes, so the next SDK frame breaks the `for await` loop. The pinned SDK closes the transport when iteration ends; an in-memory fixture using the real SDK confirmed that stdin closed and the stub exited before discovery completed. The stopper can then return `gone` without ever seeing the descendants. Ignore incoming frames during teardown without ending iteration until the tree is captured, as required by the [process-tree contract](docs/superpowers/plans/2026-12-11-mobile-companion/02-driver-claude-sdk.md#L26-L29).

- [P2] Reflect Claude conversation resets in the Taskflow transcript — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/claude-driver.ts:2865-2876
  When a user runs `/clear`, Claude emits `conversation_reset` and starts a fresh context. `handleSdkMessage()` updates the native session ID but ignores the reset, so Taskflow reports the command as completed and continues to show the old messages as part of the current conversation. A fixture using the pinned SDK confirmed that no reset or boundary event is emitted. Clear or visibly separate the old transcript so users can tell what Claude still has in context.
