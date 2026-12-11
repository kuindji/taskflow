Changes required: both startup regressions were reproduced in memory. Typechecking, lint, and 37 focused tests passed; the read-only sandbox blocked filesystem-backed verification.

Full review comments:

- [P2] Keep a CLI session interrupted if its PTY exits during resume — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/session-lifecycle.ts:1592-1597
  If a resumed CLI agent exits while its owner record is being written, `onExit` skips cleanup because `cliPublished` is still false, but publication still commits `state: "live"` and reports success. I reproduced a live session record with no PTY and no exit event; the user cannot retry resume without restarting Taskflow. Treat an early PTY exit as a failed publication and restore the interrupted record ([resume publication contract](docs/superpowers/plans/2026-12-11-mobile-companion/01-sdk-session-core.md#L76-L79)).

- [P2] Keep worktree setup pending if quit cancels init publication — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/worktree-setup.ts:136-141
  If Taskflow quits after the init shell spawns but before its session record is published, the lifecycle throws `Owner is being removed`, which this catch treats as an init failure rather than a shutdown cancellation. I reproduced a persisted `setupError` even though the init command never ran. The next boot skips setup and blocks agent launches for that task. Return a distinct shutdown cancellation from the publication guard so the worktree stays pending ([pending and failed worktree states](docs/superpowers/specs/2026-12-11-mobile-companion-design.md#L55-L57)).
