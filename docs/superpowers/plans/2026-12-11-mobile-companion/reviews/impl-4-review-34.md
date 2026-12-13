ACP approval cards can show a stale command, and the transcript can hide streamed search output or leave withdrawn plans marked as proposed. Backend typechecking and 60 focused tests passed; the read-only sandbox blocked seven filesystem-dependent tests.

Full review comments:

- [P1] Show the command from the current approval request — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-protocol.ts:1662-1665
  When an ACP permission request supplies a different command from an earlier update for the same tool call, `normalizePermissionRequest` prefers the earlier command. An in-memory check confirmed that the approval card can describe the old command while its approval is sent to the request for the new one. Use the request's explicit command when opening the card, and refresh it if a later update changes the command, as required by the [approval review contract](docs/superpowers/plans/2026-12-11-mobile-companion/reviews/impl-4-triage.md#L275).

- [P2] Upsert the tool card when streamed search output changes its kind — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:1914-1922
  When a search starts as `file_search` and then streams text the parser cannot structure, the driver switches its internal item to `tool_call` but emits only an `output` delta. A fake peer reproduced this sequence, and `SdkSessionManager` ignores that field on the existing `file_search` item. The output stays invisible until a later full upsert, contrary to the [raw-output fallback](docs/superpowers/plans/2026-12-11-mobile-companion/reviews/impl-4-triage.md#L292). Emit an upsert when the item changes kind.

- [P2] Mark withdrawn ACP plans as no longer proposed — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:1946-1949
  When an ACP v2 peer sends `plan_removed` after publishing a Markdown plan, `normalizeSessionUpdate` preserves the removal and its plan ID, but the driver returns without updating the transcript. A fake-peer check confirmed that the withdrawn plan stays marked `proposed`, even if the peer publishes a replacement. Update the existing plan item so the transcript distinguishes a withdrawn proposal from a current one.
