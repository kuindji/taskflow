Changes required: Kimi can bypass Taskflow's Manual approval setting, and the ACP driver drops plan-review information and reported costs. All 166 SDK tests, backend type-checking, and lint passed; the additional behavior checks used fake peers and inspection of the installed CLI code, not live provider sessions.

Full review comments:

- [P1] Enforce manual approvals on default Kimi SDK launches — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:1600-1605
  Taskflow omits `permissionMode` when its Kimi setting is Manual, so this branch never sets Kimi's native mode. Kimi 0.29.2 can inherit Auto or YOLO from its own configuration while still advertising `default` over ACP. In that setup, tools can run without the confirmation Taskflow's Manual setting promises. Apply the intended native permission mode explicitly before accepting prompts. [ACP approval contract](docs/superpowers/specs/2026-12-11-mobile-companion-design.md#L179-L180)

- [P2] Show Kimi's proposed plan before asking for approval — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-protocol.ts:1207-1212
  When Kimi 0.29.2 sends an `ExitPlanMode` request with one approval option, the driver emits a generic approval titled `ExitPlanMode` and drops the plan markdown carried in the tool content. It also collapses Kimi's distinct `Revise` and `Reject and Exit` options into one decision. Preserve the plan body and its distinct outcomes so users can review the proposal before choosing what happens next. [Plan review contract](docs/superpowers/plans/2026-12-11-mobile-companion/07-session-ui-package.md#L70)

- [P2] Preserve OpenCode's reported cost when a turn completes — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:1779-1784
  OpenCode 2.0.29 sends cumulative session cost in `usage_update` and token counts without cost in the `session/prompt` response. This branch replaces the earlier usage with the response, and `SdkSessionManager` then replaces the snapshot's usage with that cost-free value. A fake-peer check reproduced the cost disappearing at completion. Preserve session cost separately from per-turn token counts.
