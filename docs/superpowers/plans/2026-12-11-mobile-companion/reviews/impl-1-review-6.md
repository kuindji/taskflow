{
  "findings": [
    {
      "title": "[P1] Prevent one oversized SDK record from erasing the transcript",
      "body": "If a large tool result produces a single JSONL record over 24 MiB and pushes the log past 32 MiB, compaction starts inside that record and advances to its final newline. It then rewrites the log with an empty buffer, discarding both the new result and all previously retained history. Split oversized records before appending, or compact without letting an oversized final record erase earlier entries ([transcript retention contract](docs/superpowers/specs/2026-12-11-mobile-companion-design.md#L107-L108)).",
      "confidence_score": 0.99,
      "priority": 1,
      "code_location": {
        "absolute_file_path": "/Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/task-store.ts",
        "line_range": {"start": 961, "end": 963}
      }
    },
    {
      "title": "[P2] Stop SDK drivers even if shutdown cannot save session refs",
      "body": "If marking sessions interrupted fails because the data directory is full or temporarily unavailable, `prepareForShutdown()` throws before calling `stopAllSessions()`. The outer shutdown handler logs the error, closes PTYs, and exits without asking SDK drivers to close. Attempt SDK teardown and drain its writes even when saving the interrupted refs fails ([graceful shutdown contract](docs/superpowers/specs/2026-12-11-mobile-companion-design.md#L70)).",
      "confidence_score": 0.99,
      "priority": 2,
      "code_location": {
        "absolute_file_path": "/Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/session-lifecycle.ts",
        "line_range": {"start": 2109, "end": 2112}
      }
    },
    {
      "title": "[P2] Revalidate SDK agent ownership before committing writes",
      "body": "If an SDK session moves from task A to task B while its log request is awaiting body parsing or a store read, the handler can still append to task A using the owner captured at request entry. Recheck the token and its current owner at the mutation boundary so an in-flight request cannot write to a former owner ([scoped token contract](docs/superpowers/specs/2026-12-11-mobile-companion-design.md#L145)).",
      "confidence_score": 0.96,
      "priority": 2,
      "code_location": {
        "absolute_file_path": "/Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/api/router.ts",
        "line_range": {"start": 165, "end": 171}
      }
    },
    {
      "title": "[P2] Release owner fences when reading the removal snapshot fails",
      "body": "If a task or project read throws after `addOwnerFence()` runs, the snapshot rejects before execution reaches the cleanup `try`. Once storage recovers, that leaked fence still rejects launches and moves with `Owner is being removed` until the backend restarts. Include snapshot collection in the fence cleanup path ([owner removal contract](docs/superpowers/specs/2026-12-11-mobile-companion-design.md#L64-L67)).",
      "confidence_score": 0.99,
      "priority": 2,
      "code_location": {
        "absolute_file_path": "/Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/session-lifecycle.ts",
        "line_range": {"start": 1978, "end": 1986}
      }
    },
    {
      "title": "[P2] Enforce byte limits on all SDK event and snapshot variants",
      "body": "`request.resolved` and `session.config` bypass the event budget, and snapshots copy config options without a cap. A 600 KiB free-text answer produced a live frame over 256 KiB and a replay over 512 KiB; a 1 MiB config option also pushed a fresh snapshot over 1 MiB. Bound the final payload before sending or retaining it, including when a single event exceeds the entire replay budget ([frame and replay limits](docs/superpowers/specs/2026-12-11-mobile-companion-design.md#L120-L128)).",
      "confidence_score": 0.99,
      "priority": 2,
      "code_location": {
        "absolute_file_path": "/Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/sdk-session-manager.ts",
        "line_range": {"start": 1148, "end": 1156}
      }
    }
  ],
  "overall_correctness": "patch is incorrect",
  "overall_explanation": "The patch can erase retained SDK history, skip driver teardown on a storage error, and allow an in-flight write to a former owner. Workspace typechecks and 150 focused tests passed; the full suite did not pass."
}
