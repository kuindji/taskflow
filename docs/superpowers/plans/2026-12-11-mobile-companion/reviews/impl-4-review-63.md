Bulk ACP approvals can authorize changes to files the user was not shown. The backend typecheck and 82 focused tests passed; the read-only sandbox blocked the other 27 tests from creating temporary files.

Review comment:

- [P1] Block approval when ACP hides affected files — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-protocol.ts:2068-2074
  For ACP requests with more than 64 targets, the approval card replaces the remaining paths with a count but still offers approval for the entire operation. An in-memory check confirmed that `SdkSessionManager` accepted `allow_once` for a 65-file edit whose last path was not shown. This bypasses the [existing display guard](packages/backend/src/services/sdk/sdk-session-manager.ts#L335-L343), which blocks approval when details are truncated. Keep the preview bounded, but withhold approval until the full target list can be reviewed.
