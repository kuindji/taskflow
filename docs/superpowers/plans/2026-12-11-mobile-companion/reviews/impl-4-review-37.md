Changes required: streamed searches can evict earlier transcript history, and an ACP v2 session using the fixture's mode catalog can get stuck in Plan. All 70 focused ACP tests and backend typechecking passed; the broader SDK suite was blocked by sandbox permissions.

Full review comments:

- [P2] Avoid persisting a full search snapshot for every ACP chunk — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:2021-2024
  When an ACP peer streams structured search results, each chunk emits the entire accumulated match list, and `SdkSessionManager` persists every upsert. A fake-peer run turned 386 KiB of search output into 67 MiB of JSONL records, enough for one search to trigger repeated compaction and evict earlier turns. Coalesce these updates or persist incremental results and one final snapshot.

- [P2] Let ACP v2 OpenCode sessions return to Default from Plan — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:3651-3659
  For an ACP v2 peer that advertises `default` and `plan` but no `build`, startup accepts Default, yet the live setter rejects it. A fake peer using the checked-in v2 fixture entered Plan but could not leave: Taskflow rejected `default`, and the peer rejected the unadvertised `build`. Use the same guarded Default mapping at startup and during live changes, consistent with the [ACP config contract](docs/superpowers/plans/2026-12-11-mobile-companion/04-driver-acp.md#L39).
