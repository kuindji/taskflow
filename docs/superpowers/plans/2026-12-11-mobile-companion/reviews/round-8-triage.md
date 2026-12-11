# Plan Review Round 8 Triage (TSK-11)

Reviewer: `gpt-6.2-sol` (`reviews/round-8.md`). Every finding below was checked against Taskflow `f2dcf667`.

## Blocker

1. **Revoking a mobile `SESSION_RESUME` must restore the original interrupted ref, not delete it** — **confirmed** (`session-lifecycle.ts:784`, `task-store.ts:248`). Fix: distinguish rollback by launch kind — fresh `SESSION_CREATE` rollback removes the newly written ref, while `SESSION_RESUME` rollback restores the original `interrupted` `SessionRef` (preserving `nativeSessionId`, `agentOptions`, and `.sdk.jsonl`); assert in the test that the interrupted session and transcript survive and a later valid resume succeeds. (Spec §1, S01, S06)

## Majors

1. **`TASK_LIST` / `PROJECT_LIST` can expose an uncommitted live ref during the post-write / pre-commit window** — **confirmed** (`task-store.ts:1155`, `handlers/task.ts:76`, `handlers/project.ts:39`). Fix: maintain an in-memory `uncommittedPublishes` mask (`sessionId -> priorRef | null`) while the owner write is in flight and apply it inside `filterTaskSessions` / `filterProjectSessions` so concurrent `TASK_LIST`/`PROJECT_LIST`/broadcasts keep showing the prior state (omitted for fresh launch, `interrupted` for resume) until the synchronous post-write pairing check passes and commits; test a `TASK_LIST` / `PROJECT_LIST` request during the pending-write/rollback window. (Spec §1, S01, S06)
2. **Synchronous `verifyAgentToken` conflicted with async `getSessionOwner`** — **confirmed** (`session-lifecycle.ts:1132`). Fix: expose a purely synchronous `getLiveOrStartingOwner(sessionId): SessionOwner | null` reading the in-memory `owners` map and falling back to the in-memory startup reservation map (zero `Promise`s); exercise pre-live `200` and post-revocation `401` through the real HTTP boundary. (Spec §3, S01, S06)
3. **Spec §4 mobile allowlist wording drifted from resumable root retry and omitted archived subtasks** — **confirmed** (`Spec:228`, `task-store.ts:1338`). Fix: define one shared predicate `canDisableFailedWorktree(taskStore, taskId)` used identically by both mobile allowlist dispatch and the handler (and align Spec §4), checking whether the active root task is Failed OR already Disabled while ANY active OR archived subtask under `rootTaskId` still has a failed worktree; include an archived-child partial-failure retry test. (Spec §1 & §4, S01, S06)
