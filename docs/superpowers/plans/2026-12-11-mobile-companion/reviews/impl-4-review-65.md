Targeted checks reproduced a bulk approval that omits known file targets and a reasoning-effort reset that silently leaves the override active. The backend typecheck and 235 SDK tests passed; the separate store and skill test run was blocked by sandbox restrictions on temporary directories.

Full review comments:

- [P1] Preserve approval scope when the path verification limit is reached — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/workspace-guard.ts:482-482
  When an ACP patch names more than 256 files only in its patch text, the verifier discards the known paths as `unknown`. A fake-peer check showed that a 257-file patch offered `allow_once` without displaying any filenames, bypassing the [guard against approving truncated details](packages/backend/src/services/sdk/sdk-session-manager.ts#L335-L343). Keep verification overflow distinct from genuinely unknown scope, and withhold approval whenever known targets cannot all be shown.

- [P2] Apply or reject explicit ACP reasoning-effort resets — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:4944-4946
  When a client sends `effort: ""` to reset an override, `setConfig` returns success without changing the agent's configuration. With the OpenCode fixture, setting `high` and then resetting sent only the `high` update, so later prompts still used it. Restore the advertised default when possible, or reject the request when it cannot be applied, as the [existing SDK reset test](packages/backend/src/services/sdk/__tests__/codex-driver.test.ts#L1204-L1223) expects for Codex.
