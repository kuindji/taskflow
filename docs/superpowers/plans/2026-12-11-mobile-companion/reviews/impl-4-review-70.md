The ACP transcript can attribute a diff to the wrong file and lose the original diff. Backend typechecking, lint, and 84 focused tests passed; the remaining 32 tests were blocked by read-only sandbox restrictions.

Review comment:

- [P2] Preserve whitespace in ACP diff paths — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-protocol.ts:1262-1264
  On POSIX, filenames that differ only by trailing whitespace are distinct, but `asNonEmptyString` trims both paths before the driver matches streamed diffs to file cards. An in-memory ACP peer streamed edits to `report.md` and `report.md `; the completed transcript showed one card labeled `report.md` containing only the second file’s diff. Preserve the original path after checking that it is nonblank.
