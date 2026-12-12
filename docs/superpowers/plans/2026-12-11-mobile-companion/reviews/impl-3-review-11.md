Changes required: transport failures can leave a tool process running or strand an approval that the user can no longer answer. Backend typechecking and 50 focused tests passed; the sandbox blocked the real-child teardown test from spawning `ps`.

Full review comments:

- [P2] Capture the process tree before closing stdin on transport failure — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/jsonrpc-stdio.ts:909-910
  On macOS and Linux, if a fatal stdout error causes Taskflow to close stdin and Codex exits on EOF, a running tool in a separate process group can be reparented before the stopper captures it. I reproduced this with a simulated process table: the exit callback fired, but the tool remained alive. Use the same capture-before-EOF ordering as graceful close so the [process-tree teardown contract](docs/superpowers/plans/2026-12-11-mobile-companion/03-driver-codex-server.md#L12-L15) also holds on transport failure.

- [P2] Clear pending approvals when the RPC write pipe fails — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/jsonrpc-stdio.ts:874-882
  If an approval reply hits a broken stdin pipe while stdout remains open, the transport marks the responder settled before writing. The driver therefore drops the request without publishing a resolution, leaving the manager's approval visible and the turn waiting. A mock reproduced an `EPIPE` on Allow followed by `Pending Codex request not found` on Deny. Treat the failed pipe as a transport failure so the session clears the request and reports the failure.
