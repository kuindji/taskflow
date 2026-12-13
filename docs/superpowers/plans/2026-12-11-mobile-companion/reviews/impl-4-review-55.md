Fixture-backed checks reproduced both an approval-policy change on resume and loss of completed checklist history. Backend typechecking, lint, and 14 ACP protocol tests passed; the remaining focused suites were blocked by the read-only sandbox.

Full review comments:

- [P2] Preserve manual approvals after clearing Antigravity's policy — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:4465-4471
  In an Antigravity session started in Auto, `setConfig({ permissionMode: "" })` switches live approvals to Manual but persists an empty policy alongside `mode: "auto"`. Resume drops the empty value, falls back to Auto, and can approve workspace edits without asking again. A fixture-backed driver check reproduced the change. Reject the empty value or persist `manual` explicitly so [workspace auto-approval](docs/superpowers/plans/2026-12-11-mobile-companion/04-driver-acp.md#L44-L46) remains tied to the user's effective policy.

- [P2] Keep completed ACP checklists in transcript history — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:2505-2511
  ACP v1 `plan` updates all use the synthetic ID `legacy`, so a new checklist in a later turn is treated as a revision of the previous one. The driver then overwrites the earlier card with `items: []`, even if every task was completed. A two-turn Kimi fixture reproduced the history loss. Scope legacy checklists to their turn rather than treating the synthetic ID as a cross-turn plan identity.
