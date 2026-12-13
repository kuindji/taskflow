Fixture-backed checks showed inconsistent approval behavior in both Antigravity and OpenCode, and ACP search results are lost from the transcript. Backend typechecking and lint passed; 59 focused tests passed, and seven were blocked by the read-only sandbox.

Full review comments:

- [P1] Preserve Antigravity Plan mode through effort changes — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:1061-1062
  When Antigravity resumes in Plan via `session/set_mode`, the legacy mode state can say `plan` while the config option still says `default`. A fixture-backed check showed that changing reasoning effort then made Taskflow publish Auto and auto-approve a workspace request even though the peer was still in Plan. That incorrect mode is also saved for the next resume. Do not treat a config option that cannot represent Plan as evidence that the peer exited it; the [Plan-mode decision](docs/superpowers/plans/2026-12-11-mobile-companion/reviews/impl-4-triage.md#L225) requires Manual approvals until then.

- [P2] Restore OpenCode's selected policy when leaving Plan — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:3477-3484
  If a user selects Auto while OpenCode is in Plan and then switches back to Build, Taskflow publishes `mode: "build", permissionMode: "auto"` but keeps enforcing Manual. A fixture-backed check confirmed that a workspace edit still opens an approval card. Restore the saved approval policy when leaving Plan so the live session matches its published configuration.

- [P2] Preserve ACP search results in the transcript — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:535-542
  When an ACP `search` tool returns matches as text content, the driver parses the text but emits a `file_search` item with only the query and status. A fake-peer check confirmed that the matching path and line never reached the SDK transcript. Populate structured matches where possible and retain raw output for formats the driver cannot parse.
