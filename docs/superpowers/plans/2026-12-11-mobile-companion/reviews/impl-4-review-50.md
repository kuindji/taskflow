Changes required: ACP approvals can lose command argument boundaries, live sandbox changes can falsely report success, and withdrawn checklists remain pending. Backend typechecking and 75 focused tests passed; 21 other tests could not run because the read-only sandbox denied temporary-directory creation.

Full review comments:

- [P1] Preserve argument boundaries in ACP command approvals — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-protocol.ts:639-641
  When an ACP peer supplies a command as an argument array, `join(" ")` makes an argument containing spaces indistinguishable from multiple arguments. I verified that both forms produce the same displayed command. Because `buildApprovalScopeKey` also uses that string, a later update that changes only argument boundaries leaves the old approval valid. Preserve the argument boundaries both on the card and in the scope key, consistent with the [ACP command approval rule](docs/superpowers/plans/2026-12-11-mobile-companion/reviews/impl-4-triage.md#L413).

- [P2] Reject live sandbox changes that ACP cannot apply — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:3873-3878
  For an Antigravity session launched with `--sandbox=false`, `SDK_SESSION_SET_CONFIG` accepts a request to enable the sandbox and returns success even though the driver ignores `payload.sandbox`. A fixture-backed check confirmed that this sends no peer RPC and leaves the reported sandbox at `none`. Reject the change and tell the caller to relaunch with sandboxing enabled rather than acknowledging a protection that is not active.

- [P2] Clear task-list plans when ACP withdraws them — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:1726-1730
  When an ACP v2 peer publishes a `plan_update` with `type: "items"` and then sends `plan_removed` for the same ID, the removal handler only looks up markdown proposals. A fake peer reproduced the withdrawn checklist remaining in the transcript with its tasks still pending. Track task-list plans as well so withdrawal updates the existing card.
