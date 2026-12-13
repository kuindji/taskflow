The ACP driver can grant a request after approval policy changes, mishandle mixed handshakes, and report incorrect session usage. Backend typechecking and 39 focused protocol and driver tests passed; filesystem-dependent tests were blocked by the read-only sandbox.

Full review comments:

- [P2] Recheck approval policy after workspace validation — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:1526-1534
  If the user switches from Auto to Manual while a file request is awaiting path validation, the driver still grants `allow_once` without showing a confirmation. A fake-peer check reproduced the grant after `session.config` had already reported Manual. Recheck the active policy before replying so the request falls through to confirmation when Auto is no longer enabled ([approval contract](docs/superpowers/plans/2026-12-11-mobile-companion/04-driver-acp.md#L44-L46)).

- [P2] Detect ACP v2 session support in mixed handshakes — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-protocol.ts:115-120
  A peer that advertises `capabilities.session` alongside legacy `agentCapabilities` but omits `info` is classified as v1. The driver then treats the prompt acknowledgment as turn completion and can drop subsequent output instead of waiting for `state_update`. Detect `capabilities.session` independently of the identity fields, as required by the [ACP negotiation plan](docs/superpowers/plans/2026-12-11-mobile-companion/04-driver-acp.md#L10-L12).

- [P2] Keep session token totals separate from turn usage — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:952-961
  After a second OpenCode turn, this merge replaces the session token counts with the latest turn's counts while retaining cumulative cost. In a two-turn fake-peer check, turns using 100 and 5 input tokens left the session reporting 5, not 105. Keep turn-local counts on `turn.completed` and accumulate them separately for `session.usage`.

- [P2] Wait for Kimi skill discovery before dispatching a launch prompt — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:2183-2189
  Kimi 0.29.2 discovers skills asynchronously after `session/new`, but Taskflow sends the launch prompt without waiting for `available_commands_update`. If the launch prompt invokes a skill, Kimi can reject it as unknown before discovery finishes or run it without Taskflow context if its skill map is ready but the notification has not arrived. Wait for the initial command list before dispatching a potential skill invocation, with a bounded fallback.
