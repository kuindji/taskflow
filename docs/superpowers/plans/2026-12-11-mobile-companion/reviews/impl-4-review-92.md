Two reproduced defects affect ACP search history after restart or log compaction. Backend typechecking, lint, and 120 focused tests passed; the additional task-store and skill suites were blocked by sandbox permissions.

Full review comments:

- [P2] Settle search cards when restoring an interrupted turn — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/sdk-session-manager.ts:1109-1117
  If the backend stops during an ACP search, the resumed snapshot marks the turn `interrupted` but leaves its search card `running`. I reproduced this with a persisted search upsert and output checkpoint. The resumed driver does not replay the old turn, so the card stays running indefinitely. Settle the card during hydration while preserving its recovered matches.

- [P2] Preserve extensionless grep headers across checkpoint splits — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-protocol.ts:2522-2527
  When a discarded search checkpoint ends with an extensionless header such as `Dockerfile:` followed by only the start of a `Line N:` row, the lookahead treats that partial row as a non-match and forgets the header. I reproduced this with a log over the 32 MiB cap: after compaction, a fully retained Dockerfile match could no longer be parsed. Defer the header decision until the following line is complete, consistent with the [SDK checkpoint format](docs/superpowers/specs/2026-12-11-mobile-companion-design.md#L107-L108).
