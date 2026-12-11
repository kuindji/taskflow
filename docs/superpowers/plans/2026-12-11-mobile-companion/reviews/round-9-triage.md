# Plan Review Round 9 Triage (TSK-11)

Reviewer: `gpt-6.2-sol` (`reviews/round-9.md`). Every finding below was checked against Taskflow `f2dcf667`.

## Blocker

1. **Revocation rollback deadlocks `sessionQueue` and aborted driver's `onExit` can wipe restored ref/transcript** — **confirmed** (`keyed-queue.ts:23`, `session-lifecycle.ts:721`). Fix: inside `sessionQueue.run(sessionId)` mark the aborted launch `aborted = true` (so its `onExit` handler becomes a no-op and never touches the restored ref or `.sdk.jsonl`), perform the disk rollback (remove fresh ref or restore original `interrupted` ref), **exit** `sessionQueue.run(sessionId)`, and ONLY THEN await `handle.close()` + drain writes + release `resumingSessionIds`. (Spec §1, S01)

## Majors

1. **Stale `TASK_LIST` / `PROJECT_LIST` reads can surface a rolled-back live ref after a transient mask is cleared** — **confirmed** (`task-store.ts:550,446`, `handlers/task.ts:76`, `handlers/project.ts:39`). Fix: gate visibility in `filterTaskSessions` / `filterProjectSessions` on authoritative `publishedLiveSessions` (`isPublishedLive(session.id)`) for any `mode === "sdk"` ref claiming `bootId === config.bootId && state === "live"`: if NOT published live, project its prior `interrupted` ref (for a resume, recorded in `rolledBackOrPendingResumes`) or omit it (for an uncommitted/rolled-back fresh launch). Because `isPublishedLive` stays `false` permanently for rolled-back launches, even a paused list read that captured the disk write before rollback and resumes after rollback can never surface the rolled-back live ref. Test pausing a list read after disk capture and releasing after rollback. (Spec §1, S01, S06)
2. **`GET /api/sessions/:sessionId/owner` still used live-only lookup during startup** — **confirmed** (`session-routes.ts:253`, `session-lifecycle.ts:1132`). Fix: route `GET /api/sessions/:sessionId/owner` through the startup-aware lookup (`getLiveOrStartingOwner(sessionId) ?? await getSessionOwner(sessionId)`), preserving `projectId` resolution via `taskStore.getTask(owner.taskId)` for task-owned sessions; test both `taskId` and `projectId` through HTTP before publication and after a move. (Spec §3, S01)

## Minors

1. **Archived-child retry entry point in mobile `WorkspaceScreen` after refresh** — **confirmed**. Folded into S08: `WorkspaceScreen` checks both `task.worktree.setupError` and archived subtasks (from `MSG.TASK_LIST_ARCHIVED`, already in the mobile allowlist) for `task.id` so a Disabled root with a Failed archived child still shows the **"Use Main Checkout"** retry button after refresh.
2. **`SESSION_RESUME` payload has no `prompt` field** — **confirmed** (`ws.ts:189`). Folded into S06: run with-prompt and without-prompt variants strictly on `SESSION_CREATE`, and run `SESSION_RESUME` with `{ sessionId }`.
