Changes required: a failed transport delays credential revocation, and a queued approval can still be sent after shutdown starts. All 54 focused tests passed with the write-dependent preload disabled; backend typecheck and lint also passed.

Full review comments:

- [P2] Revoke the scoped token as soon as the Codex transport fails — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/jsonrpc-stdio.ts:917-925
  If Codex loses stdout or sends an oversized frame while the child is still alive, the transport rejects pending RPCs immediately but waits for process-tree teardown before calling `onProcessExit`. That callback revokes the session token, so surviving descendants can still make authorized Taskflow API calls while teardown is stalled. A mock with a blocked stopper reproduced the delay. Notify token revocation when the transport fails, while keeping final exit notification deferred until teardown is confirmed ([SDK driver contract](packages/backend/src/services/sdk/types.ts#L35-L40)).

- [P2] Reject queued approval replies when shutdown starts — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/jsonrpc-stdio.ts:537-545
  If an approval reply is queued behind another stdin write when the user force-stops the session, it can still reach Codex while the backend is discovering the process tree. The responder checks whether the client is closing before enqueueing, but `writeFrame` only checks whether stdin has ended before sending. A mock reproduced the queued reply being written and reported successful after `close({ force: true })` began. Recheck the transport state immediately before writing a queued reply.
