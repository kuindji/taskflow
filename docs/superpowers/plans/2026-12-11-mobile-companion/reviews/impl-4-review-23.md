Backend typechecking and all 57 focused ACP tests passed, but separate fake-peer checks reproduced stale approvals, swapped file diffs, a blocked Antigravity resume, and a pending request left behind after cancellation.

Full review comments:

- [P1] Reconfirm approvals when the target scope changes — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:2970-2972
  If an ACP peer adds a file target after Taskflow opens an approval, the card still shows the original scope and `respondRequest` sends the grant without checking what changed. A fake peer confirmed that Taskflow sent `allow_once` after a second file was added, even though only the first file was shown. Invalidate the old approval and show the updated scope before accepting a grant, so the user can confirm the operation required by the [ACP approval policy](docs/superpowers/plans/2026-12-11-mobile-companion/04-driver-acp.md#L44-L46).

- [P2] Match multi-file patch updates by path, not array position — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:350-362
  When a tool update lists the same files in a different order and omits patch text, `buildCanonicalToolItems` reuses the previous diff at the same index rather than the diff for the same path. A fake peer reproduced this: the final `LICENSE.md` item contained the `README.md` diff, and vice versa. Use stable per-file IDs and retain a previous diff only for the same file, as required by the [file-change transcript contract](docs/superpowers/specs/2026-12-11-mobile-companion-design.md#L86).

- [P2] Keep Antigravity sessions resumable when saved effort is unavailable — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:2387-2389
  If Antigravity loads a conversation but its current model no longer offers the saved reasoning effort, startup still sends that value to `session/set_config_option`. With a fake peer that rejects values outside its advertised choices, this aborted resume and left the user unable to reopen the conversation to change the setting. Reuse the compatibility check already used for OpenCode and Kimi, leaving the peer's current effort in place when the saved value is unavailable.

- [P2] Resolve pending requests when their ACP turn ends — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:1004-1008
  If an ACP v2 peer ends a turn with `idle` and `stopReason: "cancelled"` while an approval is open, without sending a separate request-cancellation notification, `finalizeActiveTurn` emits `turn.completed` but leaves the approval pending. A fake peer reproduced a completed turn with no `request.resolved`, which leaves the session in the manager's attention state with a stale card. Cancel and resolve outstanding requests belonging to the finishing turn.
