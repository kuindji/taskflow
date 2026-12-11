# Plan Review Round 7 Triage (TSK-11)

Reviewer: `gpt-6.2-sol` (`reviews/round-7.md`). Every finding below was checked against Taskflow `f2dcf667`.

## Blocker

1. **B1: Pairing revocation can race the async owner file write during live-ref publication** — **confirmed** (`session-lifecycle.ts:801`, `task-store.ts:1181`). Fix: order publication and revocation inside `sessionQueue.run(sessionId)` with a synchronous post-write check before broadcasting or dispatching any prompt: check active pairing before writing the ref, check again synchronously right after `updateTask`/`updateProject` resolves (BEFORE `owners.set`, `broadcastOwner`, or initial `prompt`); if revoked while the write was pending, roll back the ref from the owner, emit no live broadcast, tear down the driver, and dispatch zero prompts. Test revoking pairing while the owner write is suspended (both with and without an initial prompt). (Spec §1, S01, S06)

## Majors

1. **M2: Pre-live `sdk-agent` token returns `401` before revocation because `getSessionOwner` only reads the live map** — **confirmed** (`session-lifecycle.ts:836,1132`). Fix: resolve `sdk-agent` token scope via `getSessionOwner(sessionId) ?? getStartingOwner(sessionId)` (reading the launch reservation during startup, then the live `owners` map across moves); in the post-mint/pre-live revocation test, first assert the token succeeds (`200`) on a task-log request BEFORE revocation, then assert `401` immediately AFTER revocation. (Spec §3, S01, S06)
2. **M3: Partial child write during `MSG.TASK_DISABLE_FAILED_WORKTREE` leaves subtask failed and blocks retry** — **confirmed** (`worktree-setup.ts:221`, `task-store.ts:1338`). Fix: make `MSG.TASK_DISABLE_FAILED_WORKTREE` resumable — allow recovery when the root task is Failed OR when the root task is already Disabled while any subtask under `rootTaskId` still has `worktree.enabled && !worktree.path && Boolean(worktree.setupError)`, re-syncing the parent and all subtasks via `setWorktree(rootTaskId, ...)` and broadcasting `TASK_UPDATED`. Test injecting a child-write failure on attempt 1 and retrying on attempt 2 to converge the whole task family to Disabled. (Spec §1, S01)
