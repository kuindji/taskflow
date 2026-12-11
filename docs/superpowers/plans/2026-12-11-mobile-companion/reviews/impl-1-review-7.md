The patch loses retained SDK transcript detail on resume, allows queued writes to outlive their authorization, and regresses terminal history replay. Typechecking and lint passed; the focused test suite could not start because the read-only sandbox blocked temporary-directory creation.

Full review comments:

- [P2] Preserve large SDK item details across resume — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/sdk-session-manager.ts:1204-1209
  When a serialized transcript record exceeds 4 MiB, `enqueuePersistRecord` applies the live-frame field limits to the persisted copy. In an in-memory check, a completed command had 5 MiB of output before resume and only 65,534 bytes after rehydration, even though the record was well below the 32 MiB transcript cap. Persist large fields in bounded chunks instead of replacing them with the preview returned to live clients.

- [P2] Revalidate SDK agent ownership inside queued writes — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/dev-server-store.ts:73-79
  If a session moves or its token is revoked while a write is waiting on storage, the route-level check has already passed. For example, `DevServerStore.add` can wait on its queue and `readAll()` before writing with the captured scope, so the request can still change the former owner's registration. Task-log and attribute writes have the same gap. Check the current token and owner within the storage mutation, after queue waits and reads, or serialize the write with session moves and revocation.

- [P2] Keep saved Codex reasoning effort unchanged on resume — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/session-lifecycle.ts:864-869
  When a Codex session saved a reasoning effort but left the model unspecified, resume treats the saved options as fresh overrides and runs them through current model discovery. If the discovered default model no longer supports that effort, resume silently changes it. A focused check reproduced `high` becoming `low`; pass saved effective options through unchanged, as required by the [SDK core plan](docs/superpowers/plans/2026-12-11-mobile-companion/01-sdk-session-core.md#L58).

- [P2] Avoid scanning every task to replay terminal history — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/handlers/session.ts:169-172
  `SESSION_HISTORY` now calls `isSdkSession` even for a known live PTY, and that fallback reads every active task file sequentially before replaying the log. The desktop and TUI use this path when a snapshot cannot recover the terminal, so replay latency now grows with the entire task directory rather than the requested session. Use the live PTY check here too, and use the supplied owner to look up persisted sessions.
