Targeted reproductions confirmed two defects in search recovery and effort reset. Backend typechecking, scoped lint, and all 120 focused tests passed; the full backend suite could not initialize because the sandbox blocked temporary-directory creation.

Full review comments:

- [P2] Preserve search lines split across ACP updates — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/sdk-session-manager.ts:1301-1307
  When an ACP tool update ends partway through a search match and the next chunk continues that line, the manager inserts a newline between the reconstructed prefix and the continuation. A fake ACP v2 peer reproduced `partial preview` becoming `partial\n preview` in live item detail and restoring as only `partial` after replaying the checkpoint. Preserve the original line boundary so recovery retains the same match as uninterrupted completion ([streaming checkpoint contract](docs/superpowers/specs/2026-12-11-mobile-companion-design.md#L107)).

- [P2] Preserve the effort default when reselecting the active model — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:4055-4060
  When a user reselects the active model and the peer returns its unchanged config, the driver saves the current effort override as the model's default. A fake peer using the Kimi fixture reproduced this: starting at `medium`, selecting `high`, and reselecting K3 made a subsequent effort reset silently leave `high` active. Refresh the saved default only when the effective model changes.
