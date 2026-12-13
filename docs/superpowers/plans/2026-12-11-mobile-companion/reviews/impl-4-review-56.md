The ACP driver can silently ignore a requested launch setting and stall unrelated backend work while rendering a batch of diffs. Backend typechecking and the ACP protocol tests passed; tests that needed temporary directories were blocked by the read-only sandbox.

Full review comments:

- [P2] Bound synchronous diff work across an ACP update — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:341-348
  A batch that rewrites many files can block the entire backend while ACP renders before-and-after snapshots. The Myers loop copies a full trace row at each edit distance, and the limit applies separately to every file. In a read-only fake-peer check, one 2 MB update containing 60 rewritten 1,200-line files blocked the notification handler for about 860 ms before persistence. Apply a shared work budget across the update and fall back to a simpler diff when it is exhausted.

- [P2] Report unapplied Antigravity launch effort — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:3543-3544
  When a new Antigravity session requests an effort level but the selected model advertises neither an effort option nor a matching combined model ID, `applyConfigSetter` returns `false` and startup ignores it. A fake-peer check confirmed that a launch requesting `high` returned a usable session without sending an effort setter. Report that the launch option could not be applied, as live `setConfig` already does, so the user knows the model is not running with the requested setting. See the [ACP startup config contract](docs/superpowers/plans/2026-12-11-mobile-companion/04-driver-acp.md#L39).
