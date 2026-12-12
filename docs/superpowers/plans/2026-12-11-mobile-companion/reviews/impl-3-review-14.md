The new transport can report successful teardown while a Codex tool is still running. All 66 focused tests and the backend typecheck passed, but those tests did not cover this exit path.

Review comment:

- [P2] Track detached tool processes before Codex exits — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/jsonrpc-stdio.ts:974-977
  On macOS or Linux, if Codex crashes while a tool in a separate process group is still running, `watchChildExit()` first attempts tree discovery after the parent has exited. Without a previously captured tree, `process-stopper.ts` only searches the original process group, so it misses the reparented tool and reports teardown complete. An in-memory test using the real stopper logic reproduced `onExit` followed by a successful `close()` without signaling the surviving tool. Retain descendant identities while Codex is alive so this path can satisfy the [SDK process-tree requirement](docs/superpowers/specs/2026-12-11-mobile-companion-design.md#L147).
