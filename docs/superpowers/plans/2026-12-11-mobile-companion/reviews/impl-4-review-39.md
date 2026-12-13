Changes required: ACP v2 resume can ignore the saved mode, and large streamed searches can stall the backend. The 67 focused ACP tests, backend typecheck, and scoped lint passed; the workspace-guard suite was blocked by the read-only sandbox.

Full review comments:

- [P2] Restore saved Default mode when ACP v2 resumes in Plan — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:2900-2901
  When an OpenCode ACP v2 peer advertises `default` and `plan` but resumes in Plan, `isSyntheticV2Default` is false because it tests the active mode rather than the advertised modes. A fixture-backed run with a saved Default mode sent no mode setter and persisted Plan instead, leaving the session in planning with manual approvals. Detect Default support from the mode catalog and restore the saved approval policy when the switch succeeds, as specified in the [resume decision](docs/superpowers/plans/2026-12-11-mobile-companion/reviews/impl-4-triage.md#L323).

- [P2] Stop reparsing all accumulated search output on every chunk — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:1974-1979
  When an ACP peer streams a large search in many small chunks, `buildCanonicalToolItems` reparses the entire accumulated output before the deferred-upsert branch runs. That avoids repeated transcript writes but still does quadratic work on the shared backend thread. A fake-peer run took about 110 ms for 1,000 match chunks and 1.56 s for 4,000. Parse complete lines incrementally or defer parsing until the search snapshot is emitted.
