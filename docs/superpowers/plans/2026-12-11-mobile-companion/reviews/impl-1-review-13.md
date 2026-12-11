SDK rollback can skip driver teardown, CLI resume rollback can leave stale tabs, and valid worktree setups can be marked failed. Typechecking, lint, and 114 focused tests passed; the read-only sandbox blocked filesystem-backed suites.

Full review comments:

- [P2] Close the SDK driver when it exits before publication — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/sdk-session-manager.ts:2126-2129
  If a driver reports exit after registration but while the owner record is still being written, `handleNaturalExit()` removes the handle before the publication rollback calls `stopSession()`. A fake-driver check reproduced the rollback with zero `close()` calls, leaving any resources owned by the handle without teardown. Keep the handle available for rollback while revoking its token immediately, as required by the [publication rollback contract](docs/superpowers/plans/2026-12-11-mobile-companion/01-sdk-session-core.md#L68-L69).

- [P2] Keep tentative CLI resumes out of session lists — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/session-lifecycle.ts:1739-1742
  If a resumed CLI agent exits while its owner record is being written, another client can read the tentative `live` record because `filterOwnerSessions()` only gates SDK refs. I reproduced a list read returning `live` followed by a silent rollback to `interrupted`; the other client retains a dead tab without a Resume action until it refreshes. Hide the tentative ref until publication succeeds, or broadcast the restored ref on rollback.

- [P2] Preserve valid init commands that end in a semicolon — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/worktree-setup.ts:73-81
  With Bash as the system shell, a valid init command such as `bun install;` becomes `bun install;; exit $?`. I verified that Bash rejects the generated line and leaves the shell open. Under the new [worktree failure policy](docs/superpowers/specs/2026-12-11-mobile-companion-design.md#L55-L57), this now permanently blocks agent launches for the task after the timeout. Capture the exit status without adding a second command separator.

- [P2] Keep a ready worktree ready when subtask synchronization fails — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/worktree-setup.ts:237-246
  If a subtask is archived after `syncSubtaskWorktrees()` lists active children but before it updates that child, the write can fail after the parent has already been saved as Ready. The catch then overwrites the parent's valid checkout with `setupError`, so the new [Failed-state launch guard](docs/superpowers/specs/2026-12-11-mobile-companion-design.md#L56-L57) blocks agents even though initialization succeeded. Handle child synchronization failures separately from checkout or init failures.
