All 47 focused tests, backend typechecking, and lint passed. The patch still blocks Codex SDK startup on a fresh default home and can strand prompts after the RPC response stream closes.

Full review comments:

- [P2] Preserve Codex’s default-home initialization — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/codex-driver.ts:255-257
  On a fresh install where `~/.codex` does not yet exist, Taskflow resolves the built-in account to that path and exports it as `CODEX_HOME`. Codex 0.177.3 rejects an explicit nonexistent `CODEX_HOME` before the SDK handshake, whereas leaving it unset lets Codex initialize its default directory. Preserve that first-run behavior without falling back to the default account for a custom account or a resume ([Codex account isolation](docs/superpowers/plans/2026-12-11-mobile-companion/03-driver-codex-server.md#L24)).

- [P2] Reject pending RPCs when the stdout pipe closes — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/jsonrpc-stdio.ts:629-631
  If the child closes stdout but stays alive, the reader stops without marking the transport closed or rejecting any requests. I reproduced a `turn/start` remaining pending after EOF; because Codex sends it without a timeout, later prompts queue behind it indefinitely until the session is force-stopped. Treat unexpected stdout closure as a transport failure after processing any final frame.
