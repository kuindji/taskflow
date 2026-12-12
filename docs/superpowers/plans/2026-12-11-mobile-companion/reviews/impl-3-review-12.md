Transport failure can leave a tool running, and a forced stop can make Taskflow acknowledge an approval it never sent. Backend typechecking and 52 focused tests passed; the real-child teardown test was blocked by the sandbox denying `ps`.

Full review comments:

- [P2] Capture the process tree before canceling stdout — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/jsonrpc-stdio.ts:914-915
  If a fatal transport error occurs while the child is still writing stdout, canceling the reader closes the pipe and can make the child exit before `stopRecordedProcessTree()` captures its descendants. On macOS and Linux, a tool in a separate process group can then be reparented and missed by cleanup. A real Bun pipe returned `EPIPE` after cancellation, and a simulated process tree reproduced teardown reporting success while leaving the tool alive. Capture the tree before closing either pipe, as required by the [process-tree teardown contract](docs/superpowers/specs/2026-12-11-mobile-companion-design.md#L147).

- [P2] Reject approval replies that are not sent during forced stop — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/jsonrpc-stdio.ts:882-884
  If one client answers an approval while another client force-interrupts the session, the transport is already closing and `respond()` returns successfully without writing a frame. The Codex driver then records the decision and the WebSocket call reports success. I reproduced an `allow_once` resolution with no corresponding reply sent to Codex. Reject the response when the transport can no longer deliver it so teardown can resolve the pending request without recording a decision Codex never received.
