Changes required: an approval can display a different command than the request it answers, and two transcript states can remain stale. Backend typechecking and 61 focused tests passed; the read-only sandbox blocked 7 filesystem-dependent tests.

Full review comments:

- [P1] Keep the current command on status-only approval refreshes — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:1315-1318
  When an ACP permission request supplies a newer command than the tracked tool call, the approval card initially shows the right command. A later status-only update increments the tool revision and makes the refresh prefer the older tracked command, even though the approval still answers the original request. I reproduced this with a fake peer. Only replace the displayed command when an update actually supplies a new command, as intended by the [approval contract](docs/superpowers/plans/2026-12-11-mobile-companion/reviews/impl-4-triage.md#L298).

- [P2] Keep displaced file cards tracked across streamed chunks — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:1927-1929
  When a multi-file edit update narrows its diff list, the driver keeps the displaced file cards so it can settle them later. A subsequent `tool_call_content_chunk` replaces that list and loses those cards. In a fake-peer check, one file stayed `running` after the turn completed. Preserve displaced cards in the chunk handler so turn completion can settle them, as required by the [file-card reconciliation rule](docs/superpowers/plans/2026-12-11-mobile-companion/reviews/impl-4-triage.md#L228).

- [P2] Process ACP plan withdrawals while the session is idle — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:1617-1618
  If an ACP v2 peer sends `plan_removed` after the foreground turn completes, the active-turn guard drops the notification before it reaches the handler. A fake peer reproduced a withdrawn plan remaining `proposed` in the transcript. Handle removal of already-published plans independently of the active turn, consistent with the [plan withdrawal rule](docs/superpowers/plans/2026-12-11-mobile-companion/reviews/impl-4-triage.md#L300).
