Reproduced two resume defects: Antigravity can silently re-enable auto-approval, and Kimi can omit Taskflow instructions. Backend type checking passed; seven filesystem-dependent tests were blocked by the read-only sandbox.

Full review comments:

- [P1] Persist Manual approvals after an Antigravity Plan fallback — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:2711-2716
  When Antigravity rejects a saved Plan mode, the fallback enforces Manual for the current run but persists `mode: "default"` with the old `permissionMode: "auto"`. A fake-peer test confirmed that the fallback run prompts for a workspace edit, but reopening the same session auto-approves it without a user policy change. Persist Manual alongside the fallback mode so it survives the next resume.

- [P2] Restore Kimi context based on whether it was actually sent — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/session-lifecycle.ts:446-449
  If a first-prompt Kimi skill succeeds after the command-discovery wait expires, the driver can send it without `<taskflow-context>`. Resume then treats the completed non-built-in slash command as proof that context was sent. A fake-peer test confirmed that the first ordinary prompt after reopening also lacked Taskflow's instructions. Persist whether context was delivered instead of inferring it from the command name, so the fallback required by the [ACP plan](docs/superpowers/plans/2026-12-11-mobile-companion/04-driver-acp.md#L31) remains armed when needed.
