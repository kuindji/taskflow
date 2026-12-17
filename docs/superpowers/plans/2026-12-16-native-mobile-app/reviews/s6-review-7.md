Force stop can target a newer turn during reconnect, and Kimi plan approval bypasses the full-plan check. The mobile typecheck and 246 focused tests passed; simulator behavior was not verified.

Full review comments:

- [P2] Disable Force stop during reconnect resync — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/session/Composer.tsx:53-57
  If the phone disconnects after the user interrupts turn A and the desktop starts queued turn B, the mounted composer can still offer Force stop for A after the socket reconnects. In a delayed-reply check, the store stayed `ready` with turn A while its reconnect handler resynced, and the mobile `synced` flag was never cleared. Because the interrupt RPC names only the session, tapping it can stop B. Gate the control on completion of the current store sync, including reconnects, to preserve the [turn-specific stop behavior](docs/superpowers/plans/2026-12-16-native-mobile-app/06-sessions.md#L144-L149).

- [P2] Require the full plan before accepting Kimi approval — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/lib/feed-rows.ts:106-112
  Kimi sends its multi-option plan review as a `user_input` request, so this branch renders its Approve choice in a separate `QuestionCard`. When the plan arrives with `markdownTruncated`, that card still submits approval without loading the rest; only `PlanCard` checks truncation. Associate the review question with its plan and disable the approval choice until the full plan is loaded, while leaving revision and rejection available. See the [full-plan requirement](docs/superpowers/plans/2026-12-16-native-mobile-app/06-sessions.md#L228-L229).
