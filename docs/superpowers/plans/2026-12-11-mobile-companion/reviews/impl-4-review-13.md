A resumed session can display Manual while automatically approving requests. Backend type-checking, scoped lint, and 38 focused tests passed; filesystem-dependent tests were blocked by the read-only sandbox.

Full review comments:

- [P1] Restore the effective approval policy on resume — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:714-717
  If an Antigravity session starts with Skip Permissions enabled and the user switches it to Manual, resuming re-derives bypass from the original launch options. The initial ACP config event omits `permissionMode`, so `SdkSessionManager` keeps the replayed Manual value even as the driver auto-approves requests. Restore the last effective policy on resume and publish the policy the driver actually uses.

- [P2] Normalize config IDs before applying mode safeguards — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:2557-2565
  `setConfig.options` checks the raw config ID for the mode option, but `selectConfigSetterRpc` trims IDs before looking them up. An ID that only matches after trimming therefore reaches the native setter without the approval-policy mapping. For Kimi, that can enable native Auto while Taskflow still reports Manual. Use the same normalized ID for both routing and lookup.

- [P2] Match Kimi’s ACP skill aliases before injecting context — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:2115-2118
  Kimi 0.29.2 advertises custom skills as `skill:<name>` but also dispatches `/<name>` to the same skill. When that shorthand is the first prompt, the exact advertised-name lookup misses it; a fake-peer check confirmed Taskflow sends the skill invocation without its context. Conversely, case-folding can match a command that Kimi handles locally as unknown, causing Taskflow to mark context as delivered when no model ran. Match Kimi’s case-sensitive lookup and shorthand alias.

- [P2] Surface ACP refusals instead of reporting success — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:529-533
  OpenCode 2.0.29 returns `stopReason: "refusal"` without an `error` field when a provider filters a response. This fallback records the turn as completed and drops the refusal reason, so a blocked prompt can appear to have succeeded with no reply. Preserve the refusal reason in the completion event.
