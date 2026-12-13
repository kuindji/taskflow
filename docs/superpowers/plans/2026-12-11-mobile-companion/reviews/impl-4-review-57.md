A Kimi plan can be approved despite an explicit denial, and ACP can attribute a multi-file patch to one file. Backend typechecking and the ACP protocol tests passed; filesystem-dependent tests were blocked by the read-only sandbox.

Full review comments:

- [P1] Honor explicit denial before applying Kimi plan answers — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:4208-4216
  If a client cancels a Kimi plan review with `decision: "deny"` but also sends a draft answer, the `user_input` branch submits the answer before checking the denial. A fake-peer check confirmed that a draft approval was sent to Kimi and the plan was marked approved despite the explicit denial. Handle denial before reading answers, as the elicitation branch does.

- [P2] Keep multi-file patches off single-file cards — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-protocol.ts:1010-1017
  When an ACP v2 diff names one file in `changes` but includes hunks for other files in `patch`—a shape already covered by the workspace guard tests—this branch attaches the entire patch to the named file. The transcript then shows edits to other files under that file's card. Check patch attribution even when only one file is declared, and show any unattributable patch separately. See the [SDK file-change contract](docs/superpowers/specs/2026-12-11-mobile-companion-design.md#L86).
