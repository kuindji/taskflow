Changes required: overlapping Codex controls can undo an acknowledged approval-policy change or report a decision the server never received, and rename approvals omit the destination. All 38 focused tests, backend typecheck, and lint passed; separate local mocks reproduced both concurrency defects.

Full review comments:

- [P1] Preserve approval policy changes during sandbox lookup — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/codex-driver.ts:2461-2469
  When the first switch to `workspace-write` is waiting on `config/read`, a separate approval-policy change can succeed and then be overwritten by the older sandbox patch. A local mock confirmed that changing `never` to `on-request` succeeded, but the next `turn/start` still sent `never`. Serialize config updates or merge only the fields the sandbox patch supplied after the lookup so the next turn honors the [live config contract](docs/superpowers/plans/2026-12-11-mobile-companion/03-driver-codex-server.md#L30-L31).

- [P2] Reject a second response to an in-flight approval — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/codex-driver.ts:2318-2324
  If desktop and mobile respond to the same approval before the first reply finishes writing to Codex, both calls can report success and publish conflicting decisions. A local transport mock sent only `accept` to Codex but emitted both `deny` and `allow_once` to Taskflow. Claim the pending request before awaiting the write so a second caller cannot record a decision that Codex never received.

- [P2] Show both paths when asking users to approve a rename — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/codex-driver.ts:1145-1149
  For a patch update with `kind.move_path`, the mapper recognizes a rename but records only the source path. The approval then offers Allow and shows `rename <source>` without the destination, so the user cannot tell where the file will be moved. Carry the destination into the approval details and withhold Allow if either path is missing.
