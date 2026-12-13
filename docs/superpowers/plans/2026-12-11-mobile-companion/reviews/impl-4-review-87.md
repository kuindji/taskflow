Changes required: compaction can make retained search matches unusable after restart, and ACP recovery adds avoidable latency to Claude and Codex resumes. Backend typechecking and all 18 ACP protocol tests passed; filesystem-dependent tests were limited by the read-only sandbox.

Full review comments:

- [P2] Preserve grouped grep file headers during log compaction — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/task-store.ts:1148-1156
  If compaction cuts into a streamed grep file group and Taskflow restarts before the search settles, the retained `Line N:` records no longer identify their file. An in-memory replay at the production compaction limit restored a search card with no matches or count even though item detail still held about 23 MiB of match text. Preserve the active file header at the compaction boundary so the retained [streaming checkpoints](docs/superpowers/specs/2026-12-11-mobile-companion-design.md#L107-L108) remain usable.

- [P2] Skip ACP transcript scans when resuming Claude or Codex — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/session-lifecycle.ts:1527-1532
  Every SDK resume now synchronously parses the entire transcript four extra times, even though neither the Claude nor the Codex driver consumes the new recovery fields. A synthetic 30 MiB transcript with multiline tool output spent about 240 ms in those scans, blocking the backend event loop before the driver even started. Compute the new fields only for ACP sessions and keep the existing `resumeHasPriorTurns` check for Codex.
