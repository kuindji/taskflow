The patch can lose track of a Claude process after failed publication and drops output from supported Claude operations. Backend typechecking, lint, and 30 focused Claude tests passed; the read-only sandbox blocked the integration tests' temporary-directory setup.

Full review comments:

- [P2] Retain failed teardown after a publication rollback — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/session-lifecycle.ts:309-315
  If a Claude handle starts successfully but publication is cancelled and `manager.stopSession()` rejects, the failure never enters `failedStartupTeardowns`: only failures while settling `driver.start()` are recorded. A subsequent resume can overwrite the old handle in `registerLiveSession()` while its process is still running, and an owner-removal retry can miss a fresh launch that never got a persisted ref. Retain the rollback failure with its owner keys and teardown retry, just as for a failed start.

- [P2] Bound the wait for Claude process-tree teardown — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/sdk-session-manager.ts:2166-2170
  If Windows process discovery stalls in `Get-CimInstance`, Claude's `close()` never settles: the process-stopper grace periods do not bound the subprocess calls, and this branch bypasses the manager's timeout. Session close, owner removal, and backend shutdown can all remain pending. Put a deadline on the underlying teardown operation and retain the session for retry on timeout without treating the tree as stopped.

- [P2] Render Claude's local slash-command output — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/claude-driver.ts:2597-2605
  Claude sends commands such as `/usage` back as `system/local_command_output` frames, not assistant messages. The dispatcher drops those frames, so the turn completes without showing the answer. An in-memory replay of the SDK output frame followed by a successful result emitted only the user's `/usage` message and `turn.completed`. Normalize the frame into an assistant item on the matching prompt turn.

- [P2] Preserve final output from background commands — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/claude-driver.ts:2560-2569
  When a background build or test command finishes, Claude provides its log through `task_notification.output_file`. This branch records the terminal status but appends only the notification summary to the launch-time output, so the command's detail view can say it failed without showing the test failures or compiler errors. Capture the final output for the tracked command as part of [tool-result normalization](docs/superpowers/plans/2026-12-11-mobile-companion/02-driver-claude-sdk.md#L36-L39).
