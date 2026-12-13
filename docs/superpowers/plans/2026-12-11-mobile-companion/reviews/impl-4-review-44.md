The ACP driver discards Antigravity's streamed usage and can leave a withdrawn plan marked as proposed. Backend typechecking and the protocol tests passed; filesystem-dependent tests were blocked by the read-only sandbox.

Full review comments:

- [P2] Decode Antigravity's streamed turn usage — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-protocol.ts:1491-1496
  Antigravity 1.5.30 sends in-progress token counts under `update._meta.antigravity.turnUsage`. The normalizer reads only top-level counters, so it discards those updates. Session usage stays stale while the turn runs, and if the user force-stops the turn before `session/prompt` returns, the transcript loses counters the agent already reported. Decode the nested counters as per-turn usage without treating them as cumulative session totals.

- [P2] Retire the previous proposal when an ACP plan is revised — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:2167-2173
  When an ACP v2 peer revises the same `planId` in a later turn, the driver creates a second proposed card and replaces the only reference to the first. A fake-peer check confirmed that `plan_removed` then rejects the revised card but leaves the original marked `proposed`. Reconcile the earlier card when the same plan ID is updated so withdrawn plans do not remain actionable in the transcript.
