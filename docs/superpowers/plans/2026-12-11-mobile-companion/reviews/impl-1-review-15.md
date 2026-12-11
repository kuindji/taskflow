Changes required: SDK teardown can lose final transcript events, and initial prompt failures can leave clients showing an initializing session. Typechecking, lint, and 42 focused tests passed; sandbox restrictions blocked filesystem- and socket-backed suites.

Full review comments:

- [P2] Keep SDK sessions tracked until driver teardown finishes — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/sdk-session-manager.ts:2156-2165
  If a driver reports process exit before its `close()` promise settles, `handleNaturalExit()` closes event ingestion and removes the live entry even though teardown is still running. In a fake-driver check, a second stop returned early, the active-session count dropped to zero, and a final `turn.completed` event emitted during cleanup was lost. Keep the entry and its stop promise until teardown and transcript writes finish, as required by the [session teardown contract](docs/superpowers/specs/2026-12-11-mobile-companion-design.md#L66-L69).

- [P2] Surface SDK prompt failures in global session status — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/sdk-session-manager.ts:1481-1489
  If a published SDK session rejects its initial prompt before starting a turn, `reportSessionError()` updates the transcript but does not broadcast `SESSION_STATUS` or update the tray. A fake-driver check confirmed that the snapshot reports `error` while the tray stays idle and clients that only consume the [global status stream](docs/superpowers/specs/2026-12-11-mobile-companion-design.md#L129-L131) stay on `initializing`. Publish an `attention` status when the runtime enters `error`.
