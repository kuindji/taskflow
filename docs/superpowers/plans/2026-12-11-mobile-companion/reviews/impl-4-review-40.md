The ACP driver can leave a stale command approval actionable, restore the wrong Antigravity mode, and hide search results beyond the preview limit. The 208 SDK tests and backend typecheck passed; separate TaskStore tests were blocked by the read-only sandbox.

Full review comments:

- [P1] Refresh approvals when the reported command changes — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:1940-1944
  If a permission request names a different command from the preceding tool event, a later update that explicitly repeats the earlier command does not advance `commandRevision`. The approval card stays tied to the request's command, and `respondRequest` can accept it even though the latest tool update reports a different command. Check newer explicit commands against the command shown to the user, as required by the [approval refresh rule](docs/superpowers/plans/2026-12-11-mobile-companion/reviews/impl-4-triage.md#L315).

- [P2] Clear Antigravity's cached Plan mode when restoring Auto — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:3105-3113
  When Antigravity loads into Plan but Taskflow has a saved Auto mode, the startup setter switches the peer to `default` without clearing the cached legacy Plan mode. In a fixture-backed run, startup displayed Auto, but changing only the reasoning effort flipped the session back to Plan. Synchronize the cached mode and approval policy after the setter succeeds, as the [Plan-exit rule](docs/superpowers/plans/2026-12-11-mobile-companion/reviews/impl-4-triage.md#L290) requires.

- [P2] Keep large structured search results retrievable — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:563-567
  Fully parsed ACP search output is stored only as `file_search.matches`. `SdkSessionManager` caps that list at 200 in live events, snapshots, and history, and its detail endpoint cannot page through matches. An in-memory run with 201 matches advertised all 201 but exposed only 200. Preserve a pageable copy of the output when the structured preview cannot show all results, consistent with the [transcript retention decision](docs/superpowers/plans/2026-12-11-mobile-companion/reviews/impl-4-triage.md#L292).
