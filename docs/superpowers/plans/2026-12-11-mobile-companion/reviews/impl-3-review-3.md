Changes required: Codex approvals can lack the scope needed for an informed decision or accept a stale response after resume, and a sandbox mode switch can drop configured restrictions. All 34 focused tests, backend typecheck, and lint passed; the SDK manager suite was blocked by the read-only sandbox.

Full review comments:

- [P1] Show which files a patch approval covers — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/codex-driver.ts:1803-1807
  Codex can send a file-change approval with an `itemId` but no `reason` or `grantRoot`. This handler ignores `itemId` and still offers both allow options on a generic “Approve file changes” prompt, even when the corresponding patch item already contains the affected paths. Link the approval to that patch and show its scope; if the scope cannot be shown, offer only Deny.

- [P1] Preserve workspace sandbox restrictions on the first mode switch — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/codex-driver.ts:830-834
  If a session starts in read-only mode and the user switches to workspace-write, `savedWorkspaceWritePolicy` is empty and the next turn sends a bare `{ type: "workspaceWrite" }`. The [Codex schema](packages/backend/src/services/sdk/__tests__/fixtures/codex-schemas.json#L2880-L2886) defaults both temp-directory exclusions to `false`, so the switch can enable writes to `/tmp` or `$TMPDIR` even when the account explicitly excludes them. Resolve the account’s workspace-write policy before applying the switch.

- [P1] Keep approval IDs unique across session resumes — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/codex-driver.ts:1682-1687
  Taskflow keeps the same session ID on resume, but this handler exposes the new app server’s connection-local RPC IDs as Taskflow request IDs. If the new server reuses an ID, a delayed response to the old approval can match and approve a different pending action: `respondRequest` checks the session and request IDs, not the generation. Generate a fresh Taskflow request ID for each approval and keep the RPC ID internal.

- [P2] Replace stale model and effort fields when resuming Codex — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/codex-driver.ts:2076-2083
  When launch options inherit the model or effort from Codex, a live override is persisted in the transcript but omitted from the driver’s startup config event. `SdkSessionManager` replays the old override and then merges the startup event, so if Codex resumes with a different effective default, the composer still shows the old value. Publish the effective values from the resume response, or explicitly clear fields the driver does not know.

- [P2] Skip queued RPC writes after timeout or abort — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/jsonrpc-stdio.ts:516-523
  If stdin is backpressured, a request can time out or be aborted before its frame is written. The timer and abort handler remove the pending response, but the queued write still sends the request once stdin drains. A local mock reproduced the write after the caller received a timeout; for a state-changing call such as `turn/interrupt`, that means the action can still happen after the caller was told it timed out. Recheck cancellation immediately before writing the frame.
