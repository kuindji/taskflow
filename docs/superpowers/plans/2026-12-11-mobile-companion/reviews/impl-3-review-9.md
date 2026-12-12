All 49 focused tests and the backend typecheck passed, but a stdout read failure can leave a prompt pending indefinitely, and required human approvals are not negotiated.

Full review comments:

- [P2] Tear down the transport when stdout reads fail — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/jsonrpc-stdio.ts:713-716
  If `reader.read()` rejects while the child is still running, this catch exits the only stdout reader without rejecting pending RPCs or stopping the process. The Codex driver supplies neither an `onProtocolError` callback nor a timeout for `turn/start`, so the prompt can hang silently. I reproduced this with a stream read error: the request remained pending, and neither teardown nor `onExit` ran. Route read failures through the same fatal path as unexpected stdout EOF.

- [P2] Advertise support for required human approvals — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/codex-driver.ts:2135-2137
  When a managed Codex policy requires a one-time human decision, Taskflow does not declare the `requiredHumanApproval` capability defined in [`codex-schemas.json`](packages/backend/src/services/sdk/__tests__/fixtures/codex-schemas.json#L91-L94). The request handler knows how to respond to `humanCommand`, but Codex cannot route the prompt to Taskflow as a compatible reviewer, leaving the user unable to approve the command.

- [P3] Count changed content that resembles a diff header — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/codex-driver.ts:312-316
  The prefix checks skip hunk content as well as file headers. For example, deleting a Markdown `---` separator produces `----` in the diff and is reported as zero deletions. I reproduced this through an `item/completed` notification. Count additions and deletions inside hunks instead of excluding every line that starts with `+++` or `---`.
