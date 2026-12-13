Changes required: replay can corrupt persisted search results. Backend typechecking and all 18 ACP protocol tests passed; the read-only sandbox blocked the broader tests from creating temporary directories.

Review comment:

- [P2] Preserve the line break after oversized search checkpoints — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/sdk-session-manager.ts:1295-1302
  If a running search has an upsert larger than 4 MiB and then streams another match before Taskflow restarts, replay joins the first appended match to the previous match’s preview. The split checkpoint stores the existing matches without a trailing newline and prepopulates `prev`, so the newline insertion runs live but not during replay. An in-memory persistence check reproduced two separate matches becoming one after resume. Preserve the separator at the transition from replacement chunks to appended output so the [streaming checkpoint](docs/superpowers/specs/2026-12-11-mobile-companion-design.md#L107) restores the same results.
