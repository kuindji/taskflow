Changes required: a failed teardown can block closure of a later live session, and the driver can misattribute replies and misreport turn outcomes. All 56 focused tests and the backend typecheck passed; targeted in-memory replays exposed transcript and status failures not covered by those tests.

Full review comments:

- [P2] Prevent resume while prior Claude teardown is unresolved — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/session-lifecycle.ts:1220-1227
  If a resume fails and Claude's startup teardown also fails, this branch retains only the error. A second resume can still start and publish another Claude process for the same native session, but closing it fails on the old error before `stopSession()` reaches the new process. Retain a retryable teardown and check it before starting a replacement, so close can honor the [teardown-before-deletion contract](docs/superpowers/specs/2026-12-11-mobile-companion-design.md#L68).

- [P2] Keep the first background reply out of the pending prompt — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/claude-driver.ts:1234-1238
  Before the driver has seen a prompt UUID echoed, it assigns a UUID-less background reply to the active user turn. Replaying a background reply followed by a result with `queued_turn_count: 1` kept the user turn open, but both the background reply and the later user reply were stored under that turn. Defer attribution of ambiguous frames until the result identifies which turn they belong to.

- [P2] Clear the interrupt flag when force-stop fails — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/claude-driver.ts:2741-2746
  If process discovery fails before Claude is signaled, force interrupt rejects and leaves the session open, but `forceInterrupted` stays true. In an in-memory replay, two subsequent prompts returned successful results and both were recorded as interrupted. Scope the flag to the stop attempt so a failed force-stop doesn't change the status of later turns.

- [P3] Preserve confirmed filenames in unnumbered Grep results — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/claude-driver.ts:456-461
  In Grep content mode with `-n: false`, the context-row heuristic drops valid filenames such as `.env-local`, even when Claude lists the exact filename and no context was requested. An in-memory replay returned `totalMatches: 1` with an empty match list. Accept exact filename matches before applying the context heuristic.
