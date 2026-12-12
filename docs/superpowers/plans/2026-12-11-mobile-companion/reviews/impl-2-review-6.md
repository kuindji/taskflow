Resuming can overwrite stored tool history, and Claude can run with different settings than Taskflow reports. The backend typecheck and all 37 focused tests passed; separate fixtures reproduced the transcript overwrite, missing model reset, and malformed Grep path.

Full review comments:

- [P2] Preserve non-command tool records when resuming — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/sdk-session-manager.ts:1132-1135
  Claude can send a resume notification for a stopped Monitor without `task_type`, just as it does for Bash. The driver emits a command reconciliation upsert in both cases, and this branch lets it overwrite the hydrated Monitor record. A driver-to-manager fixture persisted a blank command in place of the original tool, losing its output and turn association. Apply command reconciliation only when the stored item is a `command_execution`.

- [P2] Scrub the inherited Claude effort override — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/claude-driver.ts:54-59
  When Taskflow starts with `CLAUDE_CODE_EFFORT_LEVEL` set, the driver passes it through because the scrub list contains `CLAUDE_CODE_EFFORT` instead. Claude Code gives the inherited variable precedence over the selected launch effort, so a session can report `high` while running at `low`. Strip the actual override so the [selected launch effort](docs/superpowers/plans/2026-12-11-mobile-companion/02-driver-claude-sdk.md#L31-L33) takes effect.

- [P2] Publish model resets as explicit config changes — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/claude-driver.ts:2572-2576
  When a caller sends an empty model to reset Claude to its default, `setModel(undefined)` succeeds, but the config event omits the `model` field on the wire and in the journal. Because the manager merges config events, replay keeps the previous named model. A fixture persisted `{ "model": "sonnet" }` followed by `{}`. Publish the effective default or an explicit reset value that survives serialization.

- [P3] Preserve Grep matches without line numbers — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/claude-driver.ts:442-450
  Claude supports content-mode Grep with `-n: false`. For a result such as `src/file.ts:needle`, this fallback stores the entire row as the path, so the matching file cannot be opened from the result. Parse unnumbered content as a path and preview rather than treating it as a filename-only result, per the [Grep normalization contract](docs/superpowers/plans/2026-12-11-mobile-companion/02-driver-claude-sdk.md#L39).
