Changes required: ACP can verify the wrong patch target or present an approval without the operation details needed to review it. Backend typechecking and 84 focused tests passed; the read-only sandbox blocked 33 tests that require temporary files.

Full review comments:

- [P1] Verify ACP patch targets without changing filenames — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/workspace-guard.ts:79-85
  When a POSIX edit names its targets only in patch headers, trimming the parsed path can make the workspace guard verify a different file from the one the agent will edit. The approval preview uses the same parser, so it can also show the wrong target. Preserve significant whitespace after removing patch syntax, and require confirmation if the target cannot be parsed unambiguously, as required by the [ACP workspace approval policy](docs/superpowers/plans/2026-12-11-mobile-companion/04-driver-acp.md#L44-L46).

- [P1] Keep multi-option tool requests behind approval checks — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-protocol.ts:2326-2331
  An ordinary ACP edit or command with two `allow_once` options is routed to `user_input` even when it is not a question or plan review. That route drops the normalized approval details and sends the selected option without the checks for truncated details or changed scope. Keep tool requests in the guarded approval flow even when the peer offers multiple choices; the [ACP plan](docs/superpowers/plans/2026-12-11-mobile-companion/04-driver-acp.md#L44-L46) requires confirmation for targets that cannot be verified.

- [P2] Preserve filename whitespace when assigning ACP diff hunks — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-protocol.ts:739-745
  When a multi-file unified diff edits two POSIX files whose names differ only by trailing whitespace, this parser trims the patch header but preserves the declared change path. A codec check assigned both hunks to `report.md` and left `report.md ` without a diff. Preserve the filename before the optional timestamp separator so each [file-change card](docs/superpowers/specs/2026-12-11-mobile-companion-design.md#L86) shows the correct edit.
