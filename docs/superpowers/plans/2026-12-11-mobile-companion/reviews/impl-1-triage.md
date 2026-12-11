# Section 1 Implementation Review Triage (`impl-1-review.md`)

Reviewer: `gpt-6.2-sol` (`codex exec review --uncommitted`)
Date: 2026-12-11
Outcome: 10 findings (2 P1, 8 P2) — all 10 confirmed and fixed with regression tests.

## Confirmed findings and fixes

1. **[P1] Preserve the order of CLI terminal input** (`packages/backend/src/handlers/session.ts`)
   - **Verified:** `SESSION_INPUT` awaited `isSdkSession` (which scanned `taskStore`) before `ptyManager.write`, allowing concurrent WebSocket frames to reorder.
   - **Fix:** Check `sdkSessionManager?.has(sessionId)` then `ptyManager.has(sessionId)` synchronously before writing/resizing; fall back to async durable lookup only when no live PTY exists.
   - **Test:** `session-sdk.test.ts` — concurrent `SESSION_INPUT` `"a"` then `"b"` with slow `store.listTasks` writes `["a", "b"]` with zero store scans.

2. **[P1] Enforce owner scope when updating a dev-server registration** (`dev-server-store.ts`, `dev-server-service.ts`, `dev-server-routes.ts`)
   - **Verified:** `DevServerStore.add` replaced existing registrations by PID alone, letting an `sdk-agent` token overwrite another task/project's registration with the same PID.
   - **Fix:** Added atomic owner-scope checks inside `DevServerStore.add`, `remove`, and `removeByPid` (throwing `DevServerForbiddenError` -> `403` when an `sdk-agent` targets another owner's PID/ID).
   - **Test:** `sdk-session-manager.test.ts` — Task B `sdk-agent` POST/DELETE against Task A's PID returns 403 and leaves Task A's record intact.

3. **[P2] Flush streamed transcript text to disk before completing a turn** (`sdk-session-manager.ts`)
   - **Verified:** Deltas below the 4 KiB checkpoint were never persisted when `turn.completed` or `stopSession`/`handleNaturalExit` ran without a trailing `item.upsert`.
   - **Fix:** Track per-`(itemId, field)` unpersisted deltas and flush them to `.sdk.jsonl` before writing `turn.completed` and on `stopSession`/`handleNaturalExit`.
   - **Test:** `sdk-session-manager.test.ts` — 5-byte delta + `turn.completed` replays with full text.

4. **[P2] Fence task-owned launches during project removal** (`session-lifecycle.ts`)
   - **Verified:** Task launches fenced only `task:<id>`, so a task created while `PROJECT_REMOVE` was draining could launch an orphaned SDK session.
   - **Fix:** Task-owned launches and resumes acquire/check both `task:<id>` and `project:<projectId>` fences and register `InFlightLaunch` under both keys.
   - **Test:** `session-sdk.test.ts` — creating a task and launching an SDK session while `PROJECT_REMOVE` is awaiting driver close fails with `"Owner is being removed"` and leaves zero active sessions.

5. **[P2] Apply the quit deadline while the shutdown request is pending** (`electron/src/backend-shutdown.ts`)
   - **Verified:** `await fetchFn(...)` ran before `Promise.race([exited, timedOut])`, stalling quit if the backend accepted the connection without responding.
   - **Fix:** Fire `fetchFn` with an `AbortController` without blocking the exit/timeout race, aborting on settle and calling `proc.kill()` on timeout.
   - **Test:** `electron/src/backend-shutdown.test.ts` — stalled fetch aborts and triggers `proc.kill()` within `timeoutMs`.

6. **[P2] Separate new transcript records from a torn final line** (`packages/backend/src/services/task-store.ts`)
   - **Verified:** After a crash left a torn trailing line without `\n`, the first resumed append concatenated onto that torn line and was skipped on replay.
   - **Fix:** On first append to a `.sdk.jsonl` file in a process, inspect the final byte under the log mutation lock and prepend `\n` if the file does not end with a newline.
   - **Test:** `task-store-sdk-logs.test.ts` — rebooted `TaskStore` appending after a torn line preserves both pre-crash and post-recovery records.

7. **[P2] Prevent repeated checkpoints from evicting SDK history** (`sdk-session-manager.ts`)
   - **Verified:** Checkpointing emitted full accumulated `item.upsert` copies every 4 KiB (O(N^2) bytes written).
   - **Fix:** Persist incremental 4 KiB `item.delta` records (O(N) total bytes), clearing buffered deltas when superseded by a full `item.upsert`.
   - **Test:** `sdk-session-manager.test.ts` — 256 KiB of 4 KiB deltas persists < 512 KiB total.

8. **[P2] Enforce budgets on serialized SDK frames** (`delta-coalescer.ts`, `sdk-session-manager.ts`)
   - **Verified:** Raw UTF-8 chunking allowed JSON-escaped control characters (`\u0000`) to expand 6x past the 256 KiB live-frame cap, and unbounded `turns`/`pendingRequests` could push snapshots past 1 MiB.
   - **Fix:** Split and truncate strings using exact JSON-escaped UTF-8 byte lengths, enforce the 256 KiB cap on serialized `SdkStreamEnvelope`s, and bound `pendingRequests`, `turns`, and `items` so serialized snapshots stay strictly <= 1 MiB.
   - **Test:** `sdk-session-manager.test.ts` — 64 KiB of `\u0000` deltas stay <= 256 KiB serialized per frame, and 4000 turns + 10 oversized approvals stay <= 1 MiB snapshot.

9. **[P2] Keep failed worktree checkouts eligible for cleanup** (`worktree-setup.ts`, `task-worktree-cleanup.ts`, `handlers/task.ts`)
   - **Verified:** When init failed after `git worktree add`, `worktree.path` stayed null while the checkout/branch remained on disk, and `cleanupTaskWorktree` skipped cleanup when `path` was null.
   - **Fix:** Clean up the failed checkout and branch on init failure/timeout (preserving `branch` if deletion fails), update `cleanupTaskWorktree` to derive `.worktrees/<slug>` from `branch` when `path` is null, and best-effort clean up any remaining branch in `MSG.TASK_DISABLE_FAILED_WORKTREE`.
   - **Test:** `session-sdk.test.ts` — verifies `removeWorktree` and `deleteBranch` run on init timeout.

10. **[P2] Release the SDK startup reservation when resume fails early** (`session-lifecycle.ts`)
    - **Verified:** If `resumeSession` failed during `createSession` preflight (e.g. pending worktree), `sdkSessionManager.endSessionLaunch` was never called, leaving `activeSessionCount() === 1`.
    - **Fix:** Call `sdkSessionManager?.endSessionLaunch(sessionId, { cleanupToken: true })` in `resumeSession`'s `catch` path.
    - **Test:** `session-sdk.test.ts` — failed resume on pending worktree leaves `sdkManager.activeSessionCount() === 0`.

---

# Round 2 Triage (`impl-1-review-2.md`)

Reviewer: `gpt-6.2-sol` (`codex exec review --uncommitted`)
Date: 2026-12-12
Outcome: 7 findings (2 P1, 5 P2) — all 7 confirmed and fixed with regression tests.

## Confirmed findings and fixes

1. **[P1] Do not record a branch that worktree creation failed to claim** (`worktree-setup.ts`)
   - **Verified:** `branch` was assigned before `gitService.createWorktree`, so a task losing a concurrent slug race persisted the winning task's branch and let "Use Main Checkout" delete the winner's checkout.
   - **Fix:** Assign `claimedBranch` only after `gitService.createWorktree` succeeds; persist `claimedBranch` (null on fresh failure) in `catch`.
   - **Test:** `worktree-setup.test.ts` — two concurrent setups on the same slug leave the loser with `branch: null` and `setupError`.

2. **[P1] Preserve worktree changes when initialization fails** (`worktree-setup.ts`)
   - **Verified:** `finishWorktree` automatically ran `removeWorktree` (`--force`) and `deleteBranch` (`-D`) on init failure/timeout, discarding uncommitted files without confirmation.
   - **Fix:** Keep the failed checkout and claimed `branch` intact on disk with `path: null` and `setupError` set until the user explicitly chooses "Use Main Checkout" (`MSG.TASK_DISABLE_FAILED_WORKTREE`) or deletes the task with `deleteWorktree: true`.
   - **Test:** `worktree-setup.test.ts` and `session-sdk.test.ts` — init failure/timeout does not invoke `removeWorktree` or `deleteBranch` and retains `worktree.branch`.

3. **[P2] Finish SDK launch without waiting for the initial turn** (`session-lifecycle.ts`, `sdk-session-manager.ts`)
   - **Verified:** `createSessionWithMeta` awaited `manager.sendPrompt` before `unregisterInFlightLaunch(inFlight)`, so an initial turn blocked on approval deadlocked owner removal and shutdown.
   - **Fix:** Release `inFlight` launch tracking immediately once publication commits and dispatch the initial prompt asynchronously (reporting async errors via `reportSessionError`).
   - **Test:** `session-sdk.test.ts` — `SESSION_CREATE` with a blocked `sendPrompt` returns immediately and `withTaskCascadeRemoval` closes the driver without deadlocking.

4. **[P2] Apply project removal fences to session moves** (`session-lifecycle.ts`)
   - **Verified:** `moveQueued` locked and checked only direct source/destination owner keys, allowing a move into a task created while `withProjectRemoval` was draining.
   - **Fix:** Include containing `project:<projectId>` keys for both source and destination tasks in `moveQueued`'s `withOwnerLocks` and `isOwnerRemoving` checks.
   - **Test:** `session-sdk.test.ts` — moving a live SDK session into a newly created task under a removing project rejects with `"Owner is being removed"`.

5. **[P2] Leave time for SDK process cleanup before Electron kills the backend** (`sdk-session-manager.ts`)
   - **Verified:** `STOP_HANDLE_TIMEOUT_MS` was 5000 ms (matching Electron's 5 s quit deadline), leaving zero time for `stopProcess` escalation and `.sdk.jsonl` drain.
   - **Fix:** Budgeted default teardown at 1500 ms `handle.close()` wait + 1500 ms `termGraceMs` + 500 ms `killGraceMs` (3500 ms worst-case, 1500 ms headroom inside Electron's 5 s deadline).
   - **Test:** `sdk-session-manager.test.ts` — asserts worst-case teardown + escalation budget is strictly `< 5000` ms.

6. **[P2] Enforce the SDK frame cap on collection items** (`sdk-session-manager.ts`)
   - **Verified:** `fitItemToBudget` rebuilt `budgeted` from the original `item` on every loop iteration, preventing `file_search.matches` from shrinking past half and letting 200 long matches produce a 354 KiB frame.
   - **Fix:** Cap every string field on all 11 `SdkTurnItem` variants and `SdkPendingRequest`, fit `file_search.matches`, `todo_list.items`, and `user_input.questions` greedily to remaining bytes, and verify the final serialized WebSocket frame (`<= 256 KiB`) in `emitLiveEvent`.
   - **Test:** `sdk-session-manager.test.ts` — 200-match `file_search` and 200-entry `todo_list` stay strictly `<= 256 KiB` serialized.

7. **[P2] Preserve transcript item order across SDK resume** (`sdk-session-manager.ts`)
   - **Verified:** An item introduced via a small `item.delta` stayed buffered in `unpersistedDeltas` while a subsequent `item.upsert` wrote immediately, inverting item order on replay.
   - **Fix:** Persist item creation immediately when an `item.delta` introduces a new `itemId`, drop superseded buffered deltas on `item.upsert` for the same item, and flush remaining buffered deltas before any non-delta event.
   - **Test:** `sdk-session-manager.test.ts` — delta-created assistant message followed by upserted command preserves `[msg-first, cmd-second]` and text across resume.

---

# Round 3 Triage (`impl-1-review-3.md`)

Reviewer: `gpt-6.2-sol` (`codex exec review --uncommitted`)
Date: 2026-12-12
Outcome: 7 findings (1 P1, 5 P2, 1 P3) — all 7 confirmed and fixed with regression tests.

## Confirmed findings and fixes

1. **[P1] Preserve the failed worktree when switching to the main checkout** (`handlers/task.ts`)
   - **Verified:** `MSG.TASK_DISABLE_FAILED_WORKTREE` called `cleanupTaskWorktree(rootTask, true, ...)`, silently force-removing the failed checkout and deleting its branch even though **Use Main Checkout** only switches where future sessions run.
   - **Fix:** Removed `cleanupTaskWorktree` from `MSG.TASK_DISABLE_FAILED_WORKTREE` so disabling a failed worktree only clears `setupError` and sets `worktree.enabled = false`.
   - **Test:** `session-sdk.test.ts` — verifies `MSG.TASK_DISABLE_FAILED_WORKTREE` disables the worktree cleanly without destructive cleanup.

2. **[P2] Force-terminate the backend when graceful quit times out** (`electron/src/backend-shutdown.ts`)
   - **Verified:** Calling `proc.kill()` on POSIX sends `SIGTERM`, which a stalled backend `shutdown()` handler ignores (`if (shuttingDown) return`), leaving the backend process alive.
   - **Fix:** Call `proc.kill("SIGKILL")` on POSIX when the grace timeout expires (`proc.kill()` on Windows already invokes `TerminateProcess`).
   - **Test:** `electron/src/backend-shutdown.test.ts` — verifies `SIGKILL` is passed on POSIX timeout.

3. **[P2] Make SDK startup cancellable before awaiting owner removal** (`sdk/types.ts`, `session-lifecycle.ts`, `sdk-session-manager.ts`)
   - **Verified:** `InFlightLaunch.cancel()` only set a boolean checked after `driver.start()` resolved, so a stalled `driver.start()` blocked owner removal and shutdown indefinitely.
   - **Fix:** Added `signal?: AbortSignal` to `SdkDriverStartContext`, wired `InFlightLaunch.onCancel` to abort `startAbort`, race `driver.start()` against abort, force-stop any reported child PID, and attach a `.then` close handler if a cancelled `driver.start()` resolves late.
   - **Test:** `session-sdk.test.ts` — stalled `driver.start()` receives abort signal during `withTaskCascadeRemoval`, settles immediately, and closes its late-resolving handle.

4. **[P2] Fence new subtask sessions during parent removal** (`session-lifecycle.ts`)
   - **Verified:** Task-owned launches, resumes, and moves checked only `task:<id>` and `project:<projectId>`, missing `task:<parentId>` for subtasks created while parent cascade removal was draining.
   - **Fix:** Added shared `taskAncestorFenceKeys(task)` including both `task:<parentId>` (when present) and `project:<projectId>`, and applied it across `createSessionWithMeta`, `resumeSession`, and `moveQueued`.
   - **Test:** `session-sdk.test.ts` — creating a subtask while parent `TASK_ARCHIVE` is draining rejects both `SESSION_CREATE` and `moveSession` with `"Owner is being removed"`.

5. **[P2] Persist SDK startup events only after publication succeeds** (`session-lifecycle.ts`)
   - **Verified:** `earlyEvents` were replayed into `liveRegistration.onEvent` before publication committed, writing to `.sdk.jsonl` even when pre-publish exit/rollback occurred.
   - **Fix:** Keep `callbacks.onEvent` buffered in `earlyEvents` while `!launch.published`, replay them only after publication commits inside `sessionQueue`, and clear `earlyEvents` on failure/rollback.
   - **Test:** `session-sdk.test.ts` — startup event emitted before pre-publish exit during `SESSION_RESUME` leaves original `.sdk.jsonl` completely unchanged.

6. **[P2] Run force-stop even when the driver interrupt fails** (`sdk-session-manager.ts`)
   - **Verified:** `interrupt(id, { force: true })` awaited `session.handle.interrupt(opts)` before `stopProcess`, so a rejected or hung interrupt skipped direct PID termination.
   - **Fix:** When `opts?.force` is true, race `handle.interrupt(opts).catch(() => undefined)` against a short timeout (<= 250 ms) and always invoke `stopProcess(pid, startedAt)`.
   - **Test:** `sdk-session-manager.test.ts` — force interrupt invokes `stopProcess` for both a rejecting driver and a hanging driver.

7. **[P3] Delete SDK transcripts when archiving a task** (`handlers/task.ts`, `api/routes/task-routes.ts`)
   - **Verified:** Archiving cleared `task.sessions = []` after stopping SDK sessions without deleting their `.sdk.jsonl` transcripts.
   - **Fix:** Delete cleared sessions' logs via `store.deleteSessionHistory(task.id, session.id)` after `updateTask(task.id, { sessions: [] })` in both WS and HTTP archive paths.
   - **Test:** `session-sdk.test.ts` — archiving a task with a live SDK session removes its `.sdk.jsonl` transcript.

---

# Round 4 Triage (`impl-1-review-4.md`)

Reviewer: `gpt-6.2-sol` (`codex exec review --uncommitted`)
Date: 2026-12-12
Outcome: 7 findings (1 P1, 5 P2, 1 P3) — all 7 confirmed and fixed with regression tests.

## Confirmed findings and fixes

1. **[P1] Avoid deadlocking task removal against flow launches** (`session-lifecycle.ts`, `handlers/task.ts`, `api/routes/task-routes.ts`, `api/routes.ts`, `index.ts`)
   - **Verified:** `failActiveFlows` waited for `FlowRunner`'s owner lock while holding `TaskStore` owner locks inside `withTaskCascadeRemoval`, while an active flow step held `FlowRunner`'s lock and waited for `TaskStore` owner locks in `createSession`.
   - **Fix:** Check `isAnyTargetRemoving()` before waiting on `TaskStore` owner locks in `createSessionWithMeta`, and run `failActiveFlows` via `beforeLocks` in `withDrainedOwnersForRemoval` after the removal fence is installed and before acquiring `TaskStore` owner locks.
   - **Test:** `session-sdk.test.ts` — flow holding its own lock while attempting `createSession` during `withTaskCascadeRemoval` rejects immediately and removal completes cleanly.

2. **[P2] Fence owner removal before listing descendant tasks** (`session-lifecycle.ts`)
   - **Verified:** `withProjectRemoval` and `withTaskCascadeRemoval` listed descendant tasks before installing the parent/project removal fence, leaving a window where a newly created task could receive a moved SDK session missed by the drain.
   - **Fix:** Install `addOwnerFence([rootKey])` before listing descendants inside `taskStore.withOwnerLocks([rootKey], ...)` in both `withProjectRemoval` and `withTaskCascadeRemoval`.
   - **Test:** `session-sdk.test.ts` — creating a task and attempting `moveSession` during `store.listTasks` inside `PROJECT_REMOVE` rejects with `"Owner is being removed"`.

3. **[P2] Cancel an in-flight SDK resume when closing its tab** (`session-lifecycle.ts`)
   - **Verified:** `closeClientSession` Phase 1 did not invalidate `resumingSessionIds` or cancel the in-flight launch, so a mid-`driver.start()` resume could finish and publish after `stopSession` saw no live handle.
   - **Fix:** Track `inFlightBySession`, cancel the in-flight handle and delete `resumingSessionIds` in Phase 1, await `inFlight.done` in Phase 2 before `stopSession`, and reject publication when `manager.isClosing(sessionId)`.
   - **Test:** `session-sdk.test.ts` — `MSG.SESSION_CLOSE` during mid-start `MSG.SESSION_RESUME` cancels startup, removes ref and `.sdk.jsonl`, and leaves 0 active sessions.

4. **[P2] Keep tracking SDK sessions when process termination fails** (`sdk-session-manager.ts`)
   - **Verified:** When `handle.close()` timed out/failed and `stopProcess` returned `{ status: "failed" }` or threw, `stopSession` still deleted the live session and succeeded, letting callers delete the ref while the process stayed alive.
   - **Fix:** Retain the session entry (closed, token revoked, `stopPromise` reset for retry) and throw the termination error when escalation fails so callers surface the error and can retry.
   - **Test:** `sdk-session-manager.test.ts` — failing `stopProcess` throws and keeps `has(id) === true` / `activeSessionCount() === 1`, then retry succeeds when `stopProcess` returns `"stopped"`.

5. **[P2] Revalidate mobile transcript access after the async lookup** (`sdk-session-manager.ts`)
   - **Verified:** `assertMobileReadEligible` checked pairing and owner before awaiting `isSessionMobileEligible`, so a revocation or move to `master` while awaiting could still return transcript payloads.
   - **Fix:** Revalidate `isMobilePairingActive` and `isMobileOwnerEligibleSync` synchronously immediately after `await isSessionMobileEligible(sessionId)` (and re-verify `session` is still live in `subscribe`).
   - **Test:** `sdk-session-manager.test.ts` — move to `master` or pairing revocation while `isSessionMobileEligible` is pending rejects `subscribe`, `getHistoryPage`, and `getItemDetail`.

6. **[P2] Prevent repeated quit requests from bypassing backend shutdown** (`electron/src/backend-shutdown.ts`, `electron/src/main.ts`)
   - **Verified:** `if (quitting) return;` in `before-quit` allowed a second quit request during window save or backend shutdown to exit immediately without `e.preventDefault()`.
   - **Fix:** Added `createBeforeQuitCoordinator` with `idle -> shutting_down -> ready` state transitions so repeated `before-quit` events call `e.preventDefault()` until cleanup completes and triggers the final `app.quit()`.
   - **Test:** `electron/src/backend-shutdown.test.ts` — verifies repeated quit events stay prevented until cleanup resolves.

7. **[P3] Keep workspace tabs available after worktree setup fails** (`packages/ui/src/components/workspace/Workspace.tsx`)
   - **Verified:** The `worktreeFailed` branch replaced `<SplitContainer />`, hiding existing terminals and file tabs.
   - **Fix:** Render the worktree failure notice and **Use Main Checkout** button as a top banner above `<SplitContainer />` so workspace tabs remain accessible.

---

# Round 5 Triage (`impl-1-review-5.md`)

Reviewer: `gpt-6.2-sol` (`codex exec review --uncommitted`)
Date: 2026-12-12
Outcome: 8 findings (0 P1, 7 P2, 1 P3) — all 8 confirmed and fixed with regression tests.

## Confirmed findings and fixes

1. **[P2] Cancel native-session lock waits before graceful shutdown** (`session-lifecycle.ts`)
   - **Verified:** CLI launches waiting on `nativeSessionDiscovery.acquire` did not respond to `inFlight.cancel()`, blocking `prepareForShutdown()` for up to 15 seconds.
   - **Fix:** Race `nativeSessionDiscovery.acquire` against `inFlight.onCancel` and attach a `.then((release) => release())` cleanup if the abandoned lock resolves later.
   - **Test:** `session-sdk.test.ts` — `prepareForShutdown()` immediately cancels a CLI launch waiting on `nativeSessionDiscovery.acquire` and releases the lock when it later resolves.

2. **[P2] Scope SDK exit cleanup to the exiting generation** (`sdk-session-manager.ts`, `session-lifecycle.ts`)
   - **Verified:** `callbacks.onExit` called `manager.handleNaturalExit(sessionId)` without `launch.generation`, letting a delayed exit from an aborted launch revoke a replacement generation's token and drop its live handle.
   - **Fix:** Pass `launch.generation` to `handleNaturalExit(sessionId, generation)` and ignore exits whose generation does not match the current live session (and guard the `preservingSessionsForShutdown` cleanup with `isPublishedGeneration`).
   - **Test:** `sdk-session-manager.test.ts` — `handleNaturalExit(id, staleGeneration)` leaves the live replacement session and its token intact.

3. **[P2] Close the SDK handle when startup loses the cancellation race** (`session-lifecycle.ts`)
   - **Verified:** `startSettled` could be set by `.then` in the same microtask turn before the `catch` ran, skipping disposal of the losing `startPromise`'s handle.
   - **Fix:** Replaced `startSettled` with `obtainedHandle` (set only when `Promise.race` resolves normally) so `catch` always disposes any handle returned by `startPromise`.
   - **Test:** `session-sdk.test.ts` — resolving `driver.start()` in the same turn as `withTaskCascadeRemoval` cancellation still closes the losing handle.

4. **[P2] Keep failed SDK teardowns visible so users can retry** (`session-lifecycle.ts`)
   - **Verified:** Both `closeClientSession` Phase 1 and `stopSession` deleted `publishedLiveGenerations` before awaiting `sdkSessionManager.stopSession`, hiding a still-running session when termination failed.
   - **Fix:** Delete `publishedLiveGenerations` only after `sdkSessionManager.stopSession` succeeds (in Phase 3 of `closeClientSession` and after `await` in `stopSession`).
   - **Test:** `session-sdk.test.ts` — failed `closeClientSession` keeps the live ref visible via `filterTaskSessions`, and retry removes it cleanly.

5. **[P2] Keep general task updates outside the SDK token scope** (`packages/backend/src/api/router.ts`)
   - **Verified:** `PATCH /api/tasks/:taskId` was allowed for `sdk-agent` tokens, permitting edits to task title/description/notes/pinned state beyond documented read/log/attribute permissions.
   - **Fix:** Restricted `/api/tasks/:taskId` to `GET` only for `sdk-agent` tokens (writes stay limited to `/log` and `/attributes`).
   - **Test:** `sdk-session-manager.test.ts` — `GET /api/tasks/:id` returns 200 and `PATCH /api/tasks/:id` returns 403 for an `sdk-agent` token.

6. **[P2] Report failed forced SDK interrupts** (`sdk-session-manager.ts`)
   - **Verified:** `interrupt(id, { force: true })` ignored `{ status: "failed" }` from `stopProcess` and returned success.
   - **Fix:** Throw `stopOutcome.error` when `stopProcess` returns `"failed"` (and throw `interruptFailure` if no PID is available and `handle.interrupt` failed/timed out).
   - **Test:** `sdk-session-manager.test.ts` — `interrupt(id, { force: true })` rejects with the stopper's failure message.

7. **[P2] Offer explicit cleanup when deleting a failed worktree task** (`packages/ui/src/components/sidebar/TaskCard.tsx`)
   - **Verified:** `TaskCard` required `task.worktree.path` to show **Also delete worktree and branch** and send `deleteWorktree`, hiding cleanup for failed root tasks that have `setupError` and a claimed `branch`.
   - **Fix:** Added `canDeleteWorktree` covering root tasks with either a ready `path` or `setupError && branch`, and wired it to the delete dialog switch and confirm handler.

8. **[P3] Skip the full task scan when closing a known live session** (`session-lifecycle.ts`)
   - **Verified:** `closeClientSession` unconditionally called `findSession()` even when `currentOwnerOf()` and `ptyManager`/`sdkSessionManager` already knew the owner and mode.
   - **Fix:** Skip `findSession()` whenever `liveOwner && (isLiveSdk || isLivePty)`.
   - **Test:** `session-sdk.test.ts` — closing a live PTY session via `MSG.SESSION_CLOSE` triggers 0 `store.listTasks()` calls.

---

# Round 6 Triage (`impl-1-review-6.md`)

Reviewer: `gpt-6.2-sol` (`codex exec review --uncommitted`)
Date: 2026-12-12
Outcome: 5 findings (1 P1, 4 P2) — all 5 confirmed and fixed with regression tests.

## Confirmed findings and fixes

1. **[P1] Prevent one oversized SDK record from erasing the transcript** (`task-store.ts`, `sdk-session-manager.ts`)
   - **Verified:** When a single record exceeded `SDK_SESSION_LOG_KEEP_BYTES` (24 MiB) and pushed the log past 32 MiB, `tailAtLineBoundary` returned an empty buffer and overwrote the entire `.sdk.jsonl` with empty content.
   - **Fix:** Added line-by-line reverse fallback in `compactLogToLimit` when `tailAtLineBoundary` returns empty so only oversized individual lines are skipped while earlier retained history survives, and capped individual persisted records in `SdkSessionManager.enqueuePersistRecord` to 4 MiB via `budgetStreamEvent`.
   - **Test:** `task-store-sdk-logs.test.ts` — appending a 25 MiB record after 9 MiB of history preserves the earlier history.

2. **[P2] Stop SDK drivers even if shutdown cannot save session refs** (`session-lifecycle.ts`)
   - **Verified:** If `taskStore.markBootSessionsInterrupted` threw during `prepareForShutdown()`, `sdkSessionManager.stopAllSessions()` and `sessionQueue.drain()` were skipped.
   - **Fix:** Wrapped `markBootSessionsInterrupted` in `try/catch/finally` so `stopAllSessions()` and `sessionQueue.drain()` always run before rethrowing any storage error.
   - **Test:** `session-sdk.test.ts` — throwing `ENOSPC` in `markBootSessionsInterrupted` still closes live SDK handles and leaves 0 active sessions.

3. **[P2] Revalidate SDK agent ownership before committing writes** (`api/router.ts`, `ws/server.ts`, `api/routes/task-routes.ts`, `api/routes/attribute-routes.ts`, `api/routes/dev-server-routes.ts`)
   - **Verified:** An `sdk-agent` write handler checked ownership at request entry before awaiting body parsing or store reads, so a concurrent `moveSession` could let the write land on the former owner.
   - **Fix:** Attached synchronous `revalidateOwner` to `ApiRequestContext` for `sdk-agent` requests and added `isSdkAgentOwnerCurrent` checks right before committing writes in task log, attribute, and dev-server routes.
   - **Test:** `sdk-session-manager.test.ts` — moving an SDK session from Task A to Task B while `POST /api/tasks/A/log` is awaiting `getTask` returns 403 and writes nothing to Task A.

4. **[P2] Release owner fences when reading the removal snapshot fails** (`session-lifecycle.ts`)
   - **Verified:** If `taskStore.getTask` or `getProject` threw inside `withOwnerLocks` after `addOwnerFence`, the fence leaked permanently.
   - **Fix:** Moved `withOwnerLocks` + `addOwnerFence` inside the unified `try/catch` guarded by `fenceInstalled`, releasing the fence on any snapshot error.
   - **Test:** `session-sdk.test.ts` — transient `getTask` failure inside `drainOwnerSessionsForRemoval` releases the fence so a subsequent launch succeeds.

5. **[P2] Enforce byte limits on all SDK event and snapshot variants** (`sdk-session-manager.ts`)
   - **Verified:** `request.resolved` (`answers`) and `session.config` (`availableModels`/options) bypassed `budgetStreamEvent` and `buildSnapshot`, and the ring eviction kept a single event even if it exceeded 512 KiB.
   - **Fix:** Added `fitRequestResolvedToBudget` and `fitSessionConfigToBudget` in `budgetStreamEvent` and `buildSnapshot`, and removed the `ring.length > 1` exception so `ringBytes` stays strictly `<= 512 KiB`.
   - **Test:** `sdk-session-manager.test.ts` — 600 KiB `request.resolved` answer and 1 MiB `session.config` stay `<= 256 KiB` live frame, `<= 512 KiB` replay, and `<= 1 MiB` snapshot.

---

# Round 7 Triage (`impl-1-review-7.md`)

Reviewer: `gpt-6.2-sol` (`codex exec review --uncommitted`)
Date: 2026-12-12
Outcome: 4 findings (0 P1, 4 P2) — all 4 confirmed and fixed with regression tests.

## Confirmed findings and fixes

1. **[P2] Preserve large SDK item details across resume** (`sdk-session-manager.ts`)
   - **Verified:** `enqueuePersistRecord` fell back to `budgetStreamEvent` for records > 4 MiB, truncating a 5 MiB command output down to 64 KiB on disk.
   - **Fix:** Added `splitOversizedUpsertForPersist` so oversized `item.upsert` delta fields (`text`, `output`, `diff`, `content`, `markdown`) are persisted as a base `item.upsert` plus `<= 1 MiB` `item.delta` records, preserving full detail across resume while keeping every line `<= 4 MiB`.
   - **Test:** `sdk-session-manager.test.ts` — 5 MiB `command_execution` output persists in `<= 4 MiB` lines and restores with `totalBytes === 5 MiB` in `getItemDetail`.

2. **[P2] Revalidate SDK agent ownership inside queued writes** (`errors.ts`, `dev-server-store.ts`, `dev-server-routes.ts`, `task-store.ts`, `task-routes.ts`, `attribute-routes.ts`)
   - **Verified:** Route-level revalidation ran before entering `DevServerStore` / `TaskStore` mutation queues, leaving a window where a queued write could commit after a session moved or was revoked.
   - **Fix:** Added `assertAuthorized?: () => void` inside `DevServerStore.add/removeWhere`, `TaskStore.appendTaskLog`, `TaskStore.mutateTaskAttributes`, and `TaskStore.mutateProjectAttributes` right after queue waits and reads and right before writing (throwing `DevServerForbiddenError` / `ForbiddenError` -> `403`).
   - **Test:** `sdk-session-manager.test.ts` — revoking authorization while a second `DevServerStore.add` is queued rejects it without writing.

3. **[P2] Keep saved Codex reasoning effort unchanged on resume** (`session-lifecycle.ts`)
   - **Verified:** Resumed Codex sessions still ran `normalizeCodexLaunchOptions`, which could clamp saved `reasoningEffort` when model discovery changed.
   - **Fix:** Skip `normalizeCodexLaunchOptions` when `opts.resumeSession` is set so saved Codex effective options pass through unchanged.
   - **Test:** `session-sdk.test.ts` — resuming a Codex SDK session with saved `reasoningEffort: "high"` preserves `"high"` even when `discoverCodexModels` only supports `"low"`.

4. **[P2] Avoid scanning every task to replay terminal history** (`handlers/session.ts`)
   - **Verified:** `MSG.SESSION_HISTORY` called `assertNotSdkSession` (which scanned all tasks via `findSession`) even for live PTYs and known owner payloads.
   - **Fix:** Fast-path live PTYs (`ptyManager.has(sessionId)` -> 0 scans), reject live SDK sessions synchronously, and for persisted sessions look up only the single owner supplied in the payload.
   - **Test:** `session-sdk.test.ts` — `MSG.SESSION_HISTORY` on both live and interrupted PTY sessions triggers 0 `store.listTasks()` calls.

---

# Round 8 Triage (`impl-1-review-8.md`)

Reviewer: `gpt-6.2-sol` (`codex exec review --uncommitted`)
Date: 2026-12-12
Outcome: 5 findings (1 P1, 4 P2) — all 5 confirmed and fixed with regression tests.

## Confirmed findings and fixes

1. **[P1] Verify the checkout before deleting a failed worktree** (`task-worktree-cleanup.ts`)
   - **Verified:** When reconstructing `.worktrees/<slug>` from `branch` for a failed worktree (`path: null`), `cleanupTaskWorktree` called `removeWorktree` without verifying the directory still belonged to `task.worktree.branch`.
   - **Fix:** Check `await deps.git.getBranch(derivedPath) === task.worktree.branch` before removing a derived failed-worktree directory.
   - **Test:** `session-sdk.test.ts` — skips `removeWorktree` when `getBranch` reports a different branch and removes it only when the branch matches.

2. **[P2] Preserve oversized streamed deltas in SDK transcripts** (`sdk-session-manager.ts`)
   - **Verified:** `enqueuePersistRecord` only chunked `item.upsert` > 4 MiB, falling back to live-preview truncation for oversized `item.delta` records.
   - **Fix:** Split oversized `item.delta` records into `<= 1 MiB` `item.delta` chunks via `splitUtf8Chunks` before appending.
   - **Test:** `sdk-session-manager.test.ts` — 5 MiB streamed `item.delta` splits into `<= 4 MiB` lines and restores all 5 MiB in `getItemDetail`.

3. **[P2] Gate SDK controls on successful session publication** (`sdk-session-manager.ts`, `session-lifecycle.ts`)
   - **Verified:** `registerLiveSession` exposed the handle before the owner file write committed, allowing a concurrent prompt during `SESSION_RESUME` to reach the driver before publication succeeded.
   - **Fix:** Added `published` flag gated via `requirePublish: true` + `markPublished()` called atomically when publication commits; `isLive`, `requireMutableSession`, `subscribe`, `getHistoryPage`, and `getItemDetail` require `session.published === true`.
   - **Test:** `sdk-session-manager.test.ts` — `sendPrompt` and `subscribe` reject while `requirePublish` is pending and succeed after `markPublished()`.

4. **[P2] Keep SDK launch responses consistent after publication** (`session-lifecycle.ts`)
   - **Verified:** A failing post-publish `updateProject(..., { hidden: false })` caused `createSessionWithMeta` to reject after the driver was already published, leaving the driver live and skipping the initial prompt.
   - **Fix:** Made the post-publish unhide write best-effort (logging on failure) so launch returns consistently and dispatches the initial prompt.
   - **Test:** `session-sdk.test.ts` — throwing in `updateProject({ hidden: false })` still returns `{ mode: "sdk" }` and dispatches the initial prompt.

5. **[P2] Match SDK agent instructions to scoped CLI permissions** (`internal-agent-skill.ts`, `session-lifecycle.ts`)
   - **Verified:** `buildSystemPrompt` instructed SDK agents to use `taskflow-cli browser open` even though `sdk-agent` tokens deny `/api/browser/*` and `/cdp/*`.
   - **Fix:** Added `{ sdkMode?: boolean }` to `buildSystemPrompt` so SDK launches replace the browser paragraph with instructions that Taskflow browser integration is unavailable in SDK mode.
   - **Test:** `session-sdk.test.ts` — verifies SDK `systemPrompt` states browser integration is unavailable in SDK mode and omits `taskflow-cli browser open`.

---

# Round 9 Triage (`impl-1-review-9.md`)

Reviewer: `gpt-6.2-sol` (`codex exec review --uncommitted`)
Date: 2026-12-12
Outcome: 3 findings (0 P1, 3 P2) — all 3 confirmed and fixed with regression tests.

## Confirmed findings and fixes

1. **[P2] Revoke SDK agent tokens when startup exits** (`sdk-session-manager.ts`, `session-lifecycle.ts`)
   - **Verified:** If a driver emitted `onExit` before `registerLiveSession`, `handleNaturalExit(sessionId, generation)` returned early because no live session existed yet, leaving the startup token active.
   - **Fix:** Track `agentTokenGenerationBySession` in `mintAgentToken(sessionId, generation)` so `handleNaturalExit(sessionId, generation)` revokes a pre-registration startup token when its generation matches without touching a later retry's token.
   - **Test:** `sdk-session-manager.test.ts` — verifies startup exit revokes matching generation token and ignores stale generation after retry.

2. **[P2] Persist final SDK events emitted during graceful shutdown** (`sdk-session-manager.ts`)
   - **Verified:** `stopSession` set `session.closed = true` and disposed `coalescer` before awaiting `handle.close()`, dropping buffered output and `turn.completed` emitted during teardown.
   - **Fix:** Keep `closingSessionIds` blocking new client controls while leaving event ingestion open during `handle.close()`, then flush, close, and drain `.sdk.jsonl` writes after teardown settles.
   - **Test:** `sdk-session-manager.test.ts` — verifies delta + `turn.completed` emitted inside `handle.close()` survive replay.

3. **[P2] Allow terminal editors when worktree setup fails** (`session-lifecycle.ts`)
   - **Verified:** The failed-worktree guard rejected every `type !== "shell"`, blocking terminal `editor` sessions when opening files from a failed-worktree task.
   - **Fix:** Narrowed the failed-worktree guard to `isAgentType(type)` so `shell` and `editor` sessions remain available while all CLI and SDK agents stay blocked.
   - **Test:** `session-sdk.test.ts` — verifies `type: "editor"` launches cleanly on a task with `worktree.setupError`.

---

# Round 10 Triage (`impl-1-review-10.md`)

Reviewer: `gpt-6.2-sol` (`codex exec review --uncommitted`)
Date: 2026-12-12
Outcome: 2 findings (1 P1, 1 P2) — both confirmed and fixed with regression tests.

## Confirmed findings and fixes

1. **[P1] Preserve CLI session history when quit cancels a resume** (`session-lifecycle.ts`)
   - **Verified:** When shutdown cancelled a resumed CLI session after `ptyManager.spawn()` but before the owner write committed, `catch` closed the PTY and `onExit` removed the original `interrupted` `SessionRef` and deleted its `.jsonl` history before `preservingSessionsForShutdown` was set.
   - **Fix:** Track `cliPublished` and `cliAbortedBeforePublish` so an unpublished/aborted CLI resume exit skips `removeSessionFromOwner` and `deleteSessionHistory`, leaving the original interrupted session intact and resumable.
   - **Test:** `session-sdk.test.ts` — starting `prepareForShutdown()` immediately after resumed CLI `ptyManager.spawn()` preserves both the `interrupted` ref and `.jsonl` history.

2. **[P2] Keep worktree setup pending when quit cancels its init shell** (`worktree-setup.ts`)
   - **Verified:** If shutdown started after `createWorktree` succeeded but before the init shell launched, `createSession` threw `"Taskflow is shutting down"` and `finishWorktree` persisted a permanent `setupError`.
   - **Fix:** Treat `"Taskflow is shutting down"` / `"Session launch was cancelled"` from `createSession` in `runInitCommand` as `{ ok: false, interrupted: true }` so `finishWorktree` leaves the worktree pending (no `setupError`) for `resumePendingWorktrees()` on next boot.
   - **Test:** `worktree-setup.test.ts` — `"Taskflow is shutting down"` during init launch keeps `worktree.branch` set with `path: null` and `setupError: undefined`.

---

# Round 11 Triage (`impl-1-review-11.md`)

Reviewer: `gpt-6.2-sol` (`codex exec review --uncommitted`)
Date: 2026-12-12
Outcome: 2 findings (0 P1, 2 P2) — both confirmed and fixed with regression tests.

## Confirmed findings and fixes

1. **[P2] Keep a CLI session interrupted if its PTY exits during resume** (`session-lifecycle.ts`)
   - **Verified:** If a resumed CLI PTY exited while the owner file write was in flight, `onExit` skipped cleanup (since `cliPublished` was false), but publication still committed `state: "live"` with no live PTY.
   - **Fix:** Track `cliExitedBeforePublish` in `onExit`; check it before writing and again immediately after the owner write resolves, restoring `opts.resumeSession` (`state: "interrupted"`) and throwing if the PTY exited during publication.
   - **Test:** `session-sdk.test.ts` — closing the resumed CLI PTY during `store.updateTask` rejects resume and restores the `interrupted` ref and `.jsonl` history.

2. **[P2] Keep worktree setup pending if quit cancels init publication** (`session-lifecycle.ts`)
   - **Verified:** CLI publication threw `"Owner is being removed"` for all three of `inFlight.cancelled || isAnyTargetRemoving() || !acceptingLaunches`, so a shutdown after `ptyManager.spawn()` caused `worktree-setup.ts` to record a permanent `setupError`.
   - **Fix:** Distinguish `!acceptingLaunches` (`"Taskflow is shutting down"`), `inFlight.cancelled` (`"Session launch was cancelled"`), and `isAnyTargetRemoving()` (`"Owner is being removed"`) in CLI publication so `runInitCommand` recognizes shutdown cancellation and leaves the worktree pending.
   - **Test:** `session-sdk.test.ts` — verifies CLI publication during shutdown throws `"Taskflow is shutting down"`.

---

# Round 12 Triage (`impl-1-review-12.md`)

Reviewer: `gpt-6.2-sol` (`codex exec review --uncommitted`)
Date: 2026-12-12
Outcome: 4 findings (0 P1, 4 P2) — all 4 confirmed and fixed with regression tests.

## Confirmed findings and fixes

1. **[P2] Align SDK snapshots with their stream cursor** (`sdk-session-manager.ts`)
   - **Verified:** `subscribe` flushed `coalescer` before awaiting the second `assertMobileReadEligible`, allowing a delta emitted during that await to appear in `snapshot` while still buffered in `coalescer` and replayed at a later sequence.
   - **Fix:** Complete `assertMobileReadEligible` before flushing `coalescer`, registering the subscriber, and capturing the snapshot/delta cursor synchronously with zero intervening awaits.
   - **Test:** `sdk-session-manager.test.ts` — delta emitted during async eligibility check is included in snapshot with 0 duplicate trailing deltas.

2. **[P2] Do not offer approval for a silently truncated SDK command** (`sdk-session-manager.ts`)
   - **Verified:** `budgetPendingRequest` truncated oversized approval `command` strings without setting `detailTruncated` or restricting `options`, allowing blind approval of a 70 KiB command.
   - **Fix:** Set `detailTruncated: true` and `options: ["deny"]` whenever `command` is truncated, and reject non-`"deny"` decisions in `respondRequest` for truncated commands.
   - **Test:** `sdk-session-manager.test.ts` — 70 KiB command approval exposes `detailTruncated: true` + `options: ["deny"]`, rejects `allow_once`, and accepts `deny`.

3. **[P2] Validate CLI resume before broadcasting it as live** (`session-lifecycle.ts`)
   - **Verified:** CLI publication broadcast `TASK_UPDATED` / `PROJECT_UPDATED` / `MASTER_SESSIONS_LIST` before checking `cliExitedBeforePublish` and rolling back to `interrupted`.
   - **Fix:** Run the post-write exit check and rollback before emitting any owner or `SESSION_STATUS` broadcast.
   - **Test:** `session-sdk.test.ts` — verifies 0 `TASK_UPDATED` / `SESSION_STATUS` broadcasts are emitted when a resumed CLI PTY exits during the owner write.

4. **[P2] Keep successful Bash init commands from timing out** (`worktree-setup.ts`)
   - **Verified:** Inline `#` comments in a Bash/PowerShell init command commented out the trailing `; exit $?`, keeping the init shell open until the 5-minute timeout.
   - **Fix:** Emit `\nexit $?` (and `\nif ($?) { exit 0 } else { exit 1 }` for PowerShell) when `command` contains `#` or `\n`.
   - **Test:** `worktree-setup.test.ts` — verifies `"bun install # install deps"` writes `"bun install # install deps\nexit $?\r"`.

---

# Round 13 Triage (`impl-1-review-13.md`)

Reviewer: `gpt-6.2-sol` (`codex exec review --uncommitted`)
Date: 2026-12-12
Outcome: 4 findings (0 P1, 4 P2) — all 4 confirmed and fixed with regression tests.

## Confirmed findings and fixes

1. **[P2] Close the SDK driver when it exits before publication** (`sdk-session-manager.ts`, `session-lifecycle.ts`)
   - **Verified:** If a driver fired `onExit` after `registerLiveSession` but before `markPublished()`, `handleNaturalExit()` removed the entry from `liveSessions` so publication rollback's `stopSession()` skipped `handle.close()`.
   - **Fix:** In `handleNaturalExit()`, revoke the token and close ingestion immediately, but keep unpublished sessions in `liveSessions` until rollback calls `stopSession()`. Also wrap `sessionQueue.run` in `try/catch` so any post-registration publication error always runs `stopSession()`.
   - **Test:** `session-sdk.test.ts` — driver firing `onExit(1)` during `store.updateTask` rejects launch, runs `handle.close()`, clears `liveSessions`, and revokes the agent token.

2. **[P2] Keep tentative CLI resumes out of session lists** (`instance-filter.ts`, `session-lifecycle.ts`)
   - **Verified:** `filterOwnerSessions()` only applied `priorInterruptedRefs` to `mode === "sdk"` refs, so a concurrent list/get read during a CLI resume write could observe the tentative `state: "live"` ref before rollback silently restored `state: "interrupted"`.
   - **Fix:** Populate `priorInterruptedRefs` during CLI resume publication (clearing it in `finally` after commit or rollback) and consult `gate.getPriorInterruptedRef` for tentative non-SDK live refs in `filterOwnerSessions()`.
   - **Test:** `session-sdk.test.ts` — asserts `filterTaskSessions` still exposes `state: "interrupted"` during the in-flight CLI resume `store.updateTask` write before rollback.

3. **[P2] Preserve valid init commands that end in a semicolon** (`worktree-setup.ts`)
   - **Verified:** Appending `; exit $?` to a command ending in `;` (e.g. `bun install;`) produced `bun install;; exit $?`, which Bash rejects as a syntax error, leaving the init shell open until timeout.
   - **Fix:** Separate exit onto a new line whenever the command contains `#` or `\n`, or ends with `;` or `&` (ignoring trailing whitespace).
   - **Test:** `worktree-setup.test.ts` — verifies `"bun install;"` with `/bin/bash` writes `"bun install;\nexit $?\r"`.

4. **[P2] Keep a ready worktree ready when subtask synchronization fails** (`worktree-setup.ts`, `task-store.ts`)
   - **Verified:** If `syncSubtaskWorktrees` threw after `taskStore.updateTask(taskId, { worktree })` saved the parent as Ready, the outer `catch` in `createWorktreeForTask` / `resumePendingWorktrees` overwrote the parent's valid worktree with `setupError` and `path: null`.
   - **Fix:** Broadcast the updated parent immediately in `setWorktree()`, isolate `syncSubtaskWorktrees()` in its own `try/catch`, and handle concurrent subtask archive/restore/delete not-found errors in `TaskStore.syncSubtaskWorktrees()`.
   - **Test:** `worktree-setup.test.ts` — throwing from `syncSubtaskWorktrees()` after parent creation keeps the parent's Ready `worktree.path` and leaves `setupError` undefined.

---

# Round 14 Triage (`impl-1-review-14.md`)

Reviewer: `gpt-6.2-sol` (`codex exec review --uncommitted`)
Date: 2026-12-12
Outcome: 5 findings (0 P1, 5 P2) — all 5 confirmed and fixed with regression tests.

## Confirmed findings and fixes

1. **[P2] Require full approval details before allowing approval** (`sdk-session-manager.ts`)
   - **Verified:** `budgetPendingRequest` only restricted `options` to `["deny"]` when `command` was truncated, allowing `allow_once` when `detail` (or `title`/`filePath`) exceeded the display budget.
   - **Fix:** Restrict approval `options` to `["deny"]` and set `detailTruncated: true` whenever any approval field (`title`, `filePath`, `detail`, `command`) is truncated, and validate via `fitPendingRequestToBudget` in `respondRequest` so non-`"deny"` decisions are rejected consistently.
   - **Test:** `sdk-session-manager.test.ts` — 70 KiB permission `detail` exposes `detailTruncated: true` + `options: ["deny"]`, rejects `allow_once`, and accepts `deny`.

2. **[P2] Honor inline comments in Zsh worktree init commands** (`worktree-setup.ts`)
   - **Verified:** Interactive Zsh disables `INTERACTIVE_COMMENTS` by default, so `cd . # establish directory\nexit $?` passed `#` as a literal argument and failed with exit code 1.
   - **Fix:** Prefix `setopt interactivecomments\n` when `shell === "zsh"` and the init command contains `#`.
   - **Test:** `worktree-setup.test.ts` — verifies `/bin/zsh` with `"cd . # establish directory"` writes `"setopt interactivecomments\ncd . # establish directory\nexit $?\r"`.

3. **[P2] Retry failed subtask worktree synchronization** (`worktree-setup.ts`)
   - **Verified:** After isolating subtask sync errors in `setWorktree`, a failed child write left the subtask Pending forever because `resumePendingWorktrees()` skipped both subtasks and Ready parents.
   - **Fix:** Retry `syncSubtaskWorktrees()` once in `setWorktree()` for transient failures, and reconcile any subtasks whose inherited worktree lags behind a settled parent in `resumePendingWorktrees()`.
   - **Test:** `worktree-setup.test.ts` — after `syncSubtaskWorktrees()` fails during parent creation, `resumePendingWorktrees()` reconciles the pending subtask to the parent's Ready worktree.

4. **[P2] Preserve item metadata for retained SDK transcript deltas** (`task-store.ts`)
   - **Verified:** Compacting a >32 MiB `.sdk.jsonl` transcript trimmed initial `item.upsert` lines while keeping trailing `item.delta` lines, losing `command`/`cwd` or misclassifying `tool_call` output as `command_execution` on replay.
   - **Fix:** Added `compactSdkLogBuffer()` in `TaskStore` to prepend bounded metadata-only `item.upsert` (and `turn.started`) checkpoints for any retained `item.delta` whose original `item.upsert` was trimmed away, keeping total size within `keepBytes`.
   - **Test:** `task-store-sdk-logs.test.ts` — >32 MiB of streamed `command_execution` and `tool_call` output deltas compacts with metadata checkpoints (`command`, `cwd`, `toolName`, `inputSummary`) prepended before the retained deltas.

5. **[P2] Keep startup status from masking an SDK approval** (`sdk-session-manager.ts`, `session-lifecycle.ts`)
   - **Verified:** Replaying buffered `earlyEvents` (such as `request.opened`) broadcast `SESSION_STATUS: "attention"`, and publication then unconditionally broadcast `"initializing"`, masking the approval state.
   - **Fix:** Added `SdkSessionManager.getGlobalSessionStatus()` and broadcast the post-replay status instead of hardcoded `"initializing"`.
   - **Test:** `session-sdk.test.ts` — driver emitting `request.opened` during startup results in final `SESSION_STATUS` `"attention"` with no `"initializing"` overwrite.

---

# Round 15 Triage (`impl-1-review-15.md`)

Reviewer: `gpt-6.2-sol` (`codex exec review --uncommitted`)
Date: 2026-12-12
Outcome: 2 findings (0 P1, 2 P2) — both confirmed and fixed with regression tests.

## Confirmed findings and fixes

1. **[P2] Keep SDK sessions tracked until driver teardown finishes** (`sdk-session-manager.ts`)
   - **Verified:** If a driver fired `handleNaturalExit()` while `stopSession()` was awaiting `handle.close()`, `handleNaturalExit()` set `session.closed = true` and removed the entry from `liveSessions`, causing concurrent `stopSession()` calls to return early, dropping `activeSessionCount()`, and discarding final `turn.completed` events emitted before `handle.close()` resolved.
   - **Fix:** Return early in `handleNaturalExit()` (after revoking the agent token) when `session.stopPromise || this.closingSessionIds.has(sessionId)` so `stopSession()` retains ownership of teardown, event ingestion, and `.sdk.jsonl` drain.
   - **Test:** `sdk-session-manager.test.ts` — `handleNaturalExit` inside `handle.close()` keeps `activeSessionCount() === 1`, makes concurrent `stopSession()` await teardown, and persists `turn.completed`.

2. **[P2] Surface SDK prompt failures in global session status** (`sdk-session-manager.ts`)
   - **Verified:** `reportSessionError()` emitted `session.status: "error"`, which updated snapshot state without updating `TrayStateTracker` or broadcasting `MSG.SESSION_STATUS`.
   - **Fix:** In `updateStatusAndPendingBroadcasts()`, broadcast `MSG.SESSION_STATUS: "attention"` and update `trayStateTracker` on `session.status: "error"` / `"attention"` (and `"working"` on `"working"`).
   - **Test:** `sdk-session-manager.test.ts` — `reportSessionError()` broadcasts `SESSION_STATUS: "attention"` and sets tray state to `"attention"`.
