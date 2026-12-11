# Plan Review Round 6 Triage (TSK-11)

Reviewer: `gpt-6.2-sol` (`reviews/round-6.md`). Every finding below was checked against Taskflow `f2dcf667`.

## Blocker

1. **Fresh mobile launch can publish a live session or dispatch its first turn after pairing revocation** — **confirmed** (`Spec:49,58`, `06-tailscale-mobile-auth.md:82`). Fix: apply the exact same final pairing + active-owner re-check inside `sessionQueue` on **fresh mobile launches** right before persisting the live `SessionRef` AND right before dispatching the initial `prompt` (tearing down the driver with no live ref and zero prompt invocations if revoked in flight); extend the post-mint/pre-live revocation test to assert `401` on child token, driver teardown, no live ref, and zero prompt invocations. (Spec §1 & §3, S01, S06)

## Majors

1. **`closeClientSession` re-entering `sessionQueue` stalls non-reentrant `KeyedQueue`** — **confirmed** (`keyed-queue.ts:8`). Fix: split `closeClientSession` into explicit non-reentrant three-phase boundaries: (1) inside `sessionQueue.run(sessionId)` check mobile eligibility, mark `closingSessionIds`, revoke `sdk-agent` token, cancel open pending requests, and exit queue; (2) outside `sessionQueue` await driver teardown and drain pending log writes; (3) inside `sessionQueue.run(sessionId)` remove `SessionRef`, delete `.sdk.jsonl`, clear `closingSessionIds`, and broadcast owner update. (Spec §1, S01)
2. **Moving an SDK session drops `taskflow-cli`'s owner lookup and can log to the previous owner** — **confirmed** (`taskflow-cli.sh:150`, `taskflow-cli-bin.ts:123`). Fix: permit `GET /api/sessions/:sessionId/owner` for `principal === "sdk-agent"` when `:sessionId === token.sessionId`, resolve the token's authorized owner dynamically from `sessionLifecycle.getSessionOwner(token.sessionId)` (updated on `moveSession`), and test that after moving an SDK session from Task A to Task B, owner lookup and task-log target Task B (and reject Task A). (Spec §3, S01)
3. **`MSG.TASK_DISABLE_FAILED_WORKTREE` from a failed subtask can split it from its parent's worktree** — **confirmed** (`task-store.ts:1333`). Fix: resolve `rootTaskId = task.parentId ?? task.id` in `MSG.TASK_DISABLE_FAILED_WORKTREE`, verify the root task's worktree is in the Failed state, and clear via `setWorktree(rootTaskId, { enabled: false, path: null, branch: null, pr: null })` so `syncSubtaskWorktrees` updates the parent and all subtasks atomically. Add a failed-subtask recovery test. (Spec §1, S01)

## Minor

1. **`chain.md` Codex commands used bare `reviews/` from the worktree root** — **confirmed** (`chain.md:12,36`). Updated both commands to use `docs/superpowers/plans/2026-12-11-mobile-companion/reviews/`.
