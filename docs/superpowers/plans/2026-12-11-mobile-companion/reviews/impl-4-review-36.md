Fixture-backed checks reproduced two ways an approval card can show the wrong command, and confirmed that interrupting Kimi can leave a cancelled plan marked as proposed. Backend typechecking, lint, and 69 focused ACP tests passed; the broader suite did not pass in the review environment.

Full review comments:

- [P1] Keep the approval command when only the tool title changes — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:1894-1896
  A shell update that includes `kind: "execute"` and a new title but no command still advances `commandRevision`, because the protocol normalizer uses the title as a fallback command. A fixture-backed check showed that this replaced the command from the open approval request with an older tracked command, even though the approval still answered the same request. Advance the revision only when the peer supplies a new explicit command, as required by the [approval refresh rule](docs/superpowers/plans/2026-12-11-mobile-companion/reviews/impl-4-triage.md#L306).

- [P1] Refresh ACP v2 approvals when the command changes — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-protocol.ts:1664-1668
  When a v2 approval names its command in `subject.command`, that value wins even after an explicit command update for the same `toolCallId` sets `preferTrackedCommand`. A fake peer using the v2 fixture confirmed that the original card remains actionable and continues showing the old command. Use the subject command when opening the card, but honor a later explicit update and require fresh confirmation under the [approval refresh rule](docs/superpowers/plans/2026-12-11-mobile-companion/reviews/impl-4-triage.md#L298).

- [P2] Settle the proposed plan when its review is cancelled — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:1303-1308
  Interrupting a Kimi turn while `ExitPlanMode` is awaiting a decision resolves the request as denied but leaves its transcript item marked `proposed`. A fixture-backed check reproduced that state after the turn finished as interrupted: the transcript still shows a proposal even though no review request remains. Settle the associated plan item when cancelling its pending request.
