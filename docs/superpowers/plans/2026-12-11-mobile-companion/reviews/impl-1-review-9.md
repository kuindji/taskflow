Changes required: in-memory checks reproduced all three defects. Typecheck, lint, and 12 focused tests passed; filesystem-backed tests could not run in the read-only sandbox.

Full review comments:

- [P2] Revoke SDK agent tokens when startup exits — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/sdk-session-manager.ts:2079-2084
  If an SDK driver calls `onExit` before `start()` settles, no live session has been registered yet, so this guard returns before revoking the token. An in-memory check confirmed that the token still authenticates against the starting owner after exit. Track the startup generation so its exit revokes the token immediately without revoking a later retry’s token ([SDK token contract](docs/superpowers/plans/2026-12-11-mobile-companion/01-sdk-session-core.md#L40)).

- [P2] Persist final SDK events emitted during graceful shutdown — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/sdk-session-manager.ts:1998-2002
  If a driver emits buffered output or a turn-completion event while `handle.close()` is pending, `handleDriverEvent` drops it because the session is already marked closed. A fake driver that emitted both during `close()` left only `turn.started` in the transcript, so the next launch would restore an incomplete turn. Keep rejecting new controls while closing, but accept and flush driver events until teardown finishes ([shutdown contract](docs/superpowers/plans/2026-12-11-mobile-companion/01-sdk-session-core.md#L87)).

- [P2] Allow terminal editors when worktree setup fails — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/session-lifecycle.ts:758-763
  After worktree setup fails, opening a file from that task’s workspace with a configured terminal editor fails with the init error: `openFileInApp` creates an `editor` session, and this condition rejects every non-shell session before the editor can spawn. Limit the failure gate to agent launches, as required by the [failed-worktree contract](docs/superpowers/plans/2026-12-11-mobile-companion/01-sdk-session-core.md#L64).
