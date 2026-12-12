In-memory checks reproduced overlapping prompt dispatch and unfinished transcript items after turn completion. Backend typecheck and 42 focused tests passed; the real-child teardown test was blocked because the review sandbox denied `ps`.

Full review comments:

- [P2] Prevent overlapping Codex turn starts — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/codex-driver.ts:1448-1450
  If a fast turn completes before Taskflow has finished handling its `turn/start` reply, this handler can dispatch the next queued prompt while the first dispatch still owns `dispatchingTurn`. The first dispatch then clears the flag while the second RPC is pending. An in-memory check reproduced a third prompt bypassing the queue and sending another `turn/start` before the second was acknowledged. Defer draining until the current dispatch has finished so each prompt starts its own turn.

- [P2] Settle unfinished items when a Codex turn ends — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/codex-driver.ts:1433-1441
  If an interrupted or failed turn ends without a separate `item/completed` for a partial reply or running command, this handler marks the turn finished but leaves the item streaming or running in the transcript. An in-memory check reproduced a partial reply staying marked as streaming after `turn/completed`. Settle the remaining items for that turn before emitting completion, as required by the [transcript persistence contract](docs/superpowers/specs/2026-12-11-mobile-companion-design.md#L103-L108).
