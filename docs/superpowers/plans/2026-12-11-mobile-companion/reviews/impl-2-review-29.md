In-memory replays reproduced duplicate background transcript entries and incorrect Glob totals. Backend typechecking passed, but sandbox restrictions blocked tests that require temporary files or OS process inspection.

Full review comments:

- [P2] Keep background streams open when the foreground turn ends — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/claude-driver.ts:2772-2773
  When a background subagent is still streaming as the foreground turn finishes, `handleResultMessage()` finalizes and clears the subagent’s blocks along with the foreground blocks. An in-memory replay produced two transcript entries for one reply: a partial prefix and the full reply. Only finalize and clear the stream state owned by the completed turn, preserving the [Claude streaming contract](docs/superpowers/plans/2026-12-11-mobile-companion/02-driver-claude-sdk.md#L36-L39).

- [P3] Preserve the SDK’s total for truncated Glob results — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/claude-driver.ts:603-606
  When Claude’s Glob tool truncates its file list, `numFiles` counts only the returned paths. The driver stores that count as `totalMatches` even when the SDK supplies the exact total. An in-memory replay reported 100 matches for a search with 151. Prefer the SDK’s `totalMatches` when present so the transcript does not make a partial listing look complete.
