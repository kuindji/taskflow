Changes required: graceful teardown can report success while leaving a tool process running. All 50 focused tests, backend typecheck, and lint passed; the teardown finding was reproduced with a simulated process table, not a live Codex session.

Full review comments:

- [P2] Capture the process tree before closing stdin — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/jsonrpc-stdio.ts:485-491
  On macOS and Linux, if an app server exits on stdin EOF while a tool in a separate process group is still running, `close()` waits until after the tool has been reparented to look for descendants. The fallback scan only finds processes in the server's original group, so Taskflow reports a successful close while the tool is still running. A simulated process-table test reproduced this for graceful close but not force close. Capture descendants before sending EOF, then retain the grace period before stopping survivors ([Section 3 teardown contract](docs/superpowers/plans/2026-12-11-mobile-companion/03-driver-codex-server.md#L15)).

- [P3] Count header-like content inside diff hunks — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/codex-driver.ts:327-332
  Replacing a line beginning with `-- ` with one beginning with `++ ` produces consecutive `--- ` and `+++ ` lines inside a valid hunk. The parser treats those lines as file headers and skips the rest of the hunk. An `item/completed` fixture reported zero additions and deletions for a one-line replacement. Only recognize file headers outside a hunk.
