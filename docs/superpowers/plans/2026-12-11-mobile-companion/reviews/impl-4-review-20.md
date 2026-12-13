The patch can stall resumed ACP v2 sessions and grant workspace-scoped copy approval without verifying the source. Backend typechecking and all 54 focused tests passed, but a separate fake-peer check reproduced the resume stall.

Full review comments:

- [P2] Preserve pre-ack turn completion after ACP v2 resume — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:1153-1166
  If a v2 peer sends no separate resume-state notification and the first prompt finishes with a bare `idle` before its RPC acknowledgment, this branch discards the only completion event. The turn stays running and later prompts remain queued. A fake peer reproduced the stall; moving the same `idle` after the acknowledgment completed both turns. Use a distinct resume signal rather than acknowledgment timing alone, so completion works in both orders as required by the [ACP turn contract](docs/superpowers/plans/2026-12-11-mobile-companion/04-driver-acp.md#L42).

- [P2] Check both endpoints before auto-approving ACP copies — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/workspace-guard.ts:209-214
  Under workspace auto-approval, a file-edit request carrying an ACP `copy` change can pass containment when only the destination is inside the workspace. This branch collects `path` but ignores the copy source, so the driver can grant approval without checking where the file is read from. Validate both endpoints and require confirmation if either is unknown, as specified by the [workspace approval rules](docs/superpowers/plans/2026-12-11-mobile-companion/04-driver-acp.md#L44-L46).
