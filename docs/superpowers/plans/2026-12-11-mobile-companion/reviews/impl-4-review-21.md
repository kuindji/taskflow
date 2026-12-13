Workspace approval can use a stale target list, and the resume and transcript issues were reproduced with an in-memory ACP peer. Backend typechecking and 47 focused tests passed; seven filesystem-dependent tests could not run because the sandbox blocked temporary-directory creation.

Full review comments:

- [P1] Revalidate streamed paths before auto-approving — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:1648-1651
  With workspace auto-approval enabled, the driver snapshots the tool’s paths before awaiting the filesystem checks. If a diff chunk adds another target while those checks are pending, the final branch can approve the tool without checking that target. Re-read the tracked paths before sending approval and prompt if any target is new or unknown, as required by the [workspace approval contract](docs/superpowers/plans/2026-12-11-mobile-companion/04-driver-acp.md#L44-L46).

- [P2] Resume OpenCode sessions when the saved model is unavailable — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:2166-2173
  If a model selected during a session is later removed from OpenCode’s catalog, `session/load` can succeed with a valid model but the subsequent setter re-applies the unavailable saved model and aborts startup. Every retry hits the same saved override, so the user cannot reopen the conversation to select another model. Keep the model returned by the peer when the saved override is no longer available.

- [P2] Preserve every file operation in multi-file patches — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:334-340
  When one OpenCode patch creates one file and deletes another, the driver emits a single `file_change` item for the first path. The second file appears only as text in the combined diff, so transcript consumers cannot identify it as a deletion from the structured event. Emit a separately identified change for each path and operation in the [transcript contract](docs/superpowers/specs/2026-12-11-mobile-companion-design.md#L86).
