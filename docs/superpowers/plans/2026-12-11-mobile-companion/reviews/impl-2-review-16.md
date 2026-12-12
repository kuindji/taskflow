Backend typechecking and all 95 focused tests passed, but separate fixtures reproduced a surviving descendant after successful teardown, missing live output on the first resumed reply, and an incorrect Bash exit code.

Full review comments:

- [P2] Include descendants spawned during POSIX process discovery — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/process-stopper.ts:385-396
  After taking the process-table snapshot, the stopper now runs a separate `ps` lookup for each descendant before sending any signals. A running build can spawn another worker during those lookups; the worker is absent from the captured PID list, so teardown can return `stopped` while it is still running. A process-table fixture reproduced this. Capture start times in the same snapshot and account for new descendants during teardown to meet the [full-tree stop contract](docs/superpowers/plans/2026-12-11-mobile-companion/02-driver-claude-sdk.md#L26-L29).

- [P2] Stream the first resumed reply on Claude CLIs without prompt UUIDs — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/claude-driver.ts:1145-1145
  Every resumed session starts with `hasPendingBackgroundWork` set, even when there are no background tasks. On a CLI that does not echo prompt UUIDs, this buffers all text and thinking events for the first resumed prompt until the final result. Replaying the same frames against a fresh and a resumed session confirmed that only the fresh session streamed before the result. Preserve live delivery for resumed legacy sessions rather than treating resume itself as evidence of background work.

- [P3] Preserve Bash exit codes from the original tool result — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/claude-driver.ts:718-721
  When Claude supplies the exit code in the tool-result text and provides structured stdout or stderr without a numeric code, the driver replaces the text before parsing it. A replay with `Exit code 127` in the tool result and `command not found` in structured stderr produced exit code `1`. Parse the original result text for the fallback exit code while keeping the structured output for display.
