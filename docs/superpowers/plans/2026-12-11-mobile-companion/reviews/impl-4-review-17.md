Read-only fake-peer checks reproduced delayed credential revocation, a stalled resumed turn, an unbounded interrupt write, and stale cost totals. Backend typechecking and 44 focused tests passed; seven filesystem-dependent tests were blocked by the read-only sandbox.

Full review comments:

- [P2] Revoke ACP credentials when the peer exits during startup — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:845-849
  If an ACP peer exits before `start()` finishes, the `!started` guard suppresses `onProcessExit`, so `session-lifecycle` leaves the scoped token valid while startup teardown is pending. A fake peer reproduced this when OpenCode exited during plugin verification. Forward the process-exit callback immediately, independently of final teardown, as required by the [credential lifecycle contract](docs/superpowers/specs/2026-12-11-mobile-companion-design.md#L145).

- [P2] Do not discard the first foreground idle after ACP resume — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:1146-1157
  When a v2 peer sends its resume idle with a replay marker, the replay filter returns without clearing `awaitingResumeStateSync`. If the first prompt then finishes with a bare idle and no output, the driver mistakes that completion for resume sync. A fake peer reproduced the turn staying active and blocking the next queued prompt. Consume resume state separately from the foreground idle required by the [ACP turn contract](docs/superpowers/plans/2026-12-11-mobile-companion/04-driver-acp.md#L35-L42).

- [P2] Include the cancel write in the ACP interrupt deadline — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:2635-2644
  If the peer stops reading stdin while a write is pending, `rpc.notify("session/cancel")` waits on the stdio queue and the interrupt timer never starts. A fake peer with a blocked write stayed pending past the configured deadline. Start the deadline before sending the notification so the caller can escalate on time, as required by the [graceful interrupt contract](docs/superpowers/specs/2026-12-11-mobile-companion-design.md#L147-L148).

- [P2] Keep accumulating ACP session cost across turns — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:1063-1069
  When a v2 peer reports per-turn cost on idle without a separate cumulative `usage_update`, the first computed total is saved in `sessionUsage` and then takes precedence over every later computed total. Two fake-peer turns costing $0.10 and $0.20 left the session at $0.10 instead of $0.30. Distinguish peer-reported cumulative cost from the driver's running total.
