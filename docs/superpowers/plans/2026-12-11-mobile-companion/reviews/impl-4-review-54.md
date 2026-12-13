Fixture-based checks reproduced an Antigravity setting change on resume, and direct checks reproduced both transcript rendering defects. Backend typechecking passed; tests requiring temporary files were blocked by the read-only sandbox.

Full review comments:

- [P2] Restore Antigravity effort through the legacy model setter — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:3351-3356
  An Antigravity session launched with `gemini-4-neon` and `effort: "xhigh"` resumes at `high` against the captured `session/load` response. `applyCompatibleResumedEffort` skips `xhigh` because it is absent from `thought_level`, even though the same response advertises `gemini-4-neon-xhigh` through the legacy model setter. Reuse the existing combined-model fallback before publishing the resumed config, so reopening the session does not overwrite the saved effort.

- [P2] Preserve final-newline changes in ACP file diffs — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:308-311
  When an ACP peer supplies before-and-after snapshots and the edit only adds or removes the final newline, `splitSnapshotLines` makes the snapshots identical. For example, changing `"line\n"` to `"line"` produces only the two file headers and no hunk, so the transcript does not show the edit. Preserve whether each snapshot ended with a newline and render the corresponding unified diff marker.

- [P3] Include spaced root-level filenames in structured glob results — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:611-616
  When a glob returns `project notes.md` alongside `README.md`, the structured search item lists only `README.md` and reports one match. The spaced-path branch requires a directory separator, so it drops valid filenames at the workspace root. The raw output still contains both paths, but the structured list and count are wrong.
