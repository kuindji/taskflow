# Section 3: The wait

## Task 3.1: Schedules can be held

**Files:** Modify `packages/backend/src/services/scheduler-service.ts`; test in `packages/backend/tests/services/scheduler-service.test.ts`.

**Produces:** `setHeld(held: boolean): void`, `listRuns(): { scheduleId: string; sessionId: string | null; since: string | null }[]` (runs in progress, being launched, or checking their condition).

- [ ] **Step 1: Failing tests.** Held and due → no spawn, `nextRunAt` and `lastError` unchanged; release → it runs once. "Run now" while held → rejects with `Taskflow is about to restart. Run it again afterwards.` A run already going appears in `listRuns()` and can finish. A new service instance runs a schedule whose `nextRunAt` passed while held.
- [ ] **Step 2:** Implement, tests pass. **Step 3:** Commit `feat(schedules): hold due runs while a restart is pending`.

## Task 3.2: The coordinator

A commit is the stop. The backend saves the list, checks one last time and starts shutting down in the same tick, so nothing can start between "ready" and "stopped". Electron installs or relaunches only after the backend process has exited.

**Files:** Create `packages/backend/src/services/restart-coordinator.ts`, `packages/backend/src/services/restart-resume-file.ts`, tests beside the other service tests. Modify `packages/shared/src/types/restart.ts`, `config.ts` (`restartResumeFile: join(BASE_DIR, "restart-resume-<instanceId>.json")`), `data-dir-gate.ts`, `session-lifecycle.ts`.

**Produces:**

```ts
// shared/types/restart.ts
type RestartBlocker =
    | { kind: "chat"; sessionId: string; label: string; owner: SessionOwnerRef; state: ChatBusyState; since: string | null }
    | { kind: "schedule"; scheduleId: string; name: string; since: string | null }
    | { kind: "request"; label: string; since: string }; // the oldest request in progress
interface RestartWaitStatus {
    waiting: boolean;
    totalChats: number;
    blockers: RestartBlocker[]; // needs-you first, then oldest first
    terminals: number;  // live PTYs, without scheduled runs
    devServers: number; // alive and registered by a live chat
}

// restart-resume-file.ts
interface RestartResumeEntry {
    sessionId: string;
    label: string;
    cutOff: boolean;
    queueHeld: boolean;
    queued: boolean;
    unread: boolean;
    startedBySessionId: string | null;
    heldChats: string[];
}
/** Something the owner must still be told, whatever happens to the chat. */
interface RestartReport { sessionId: string; label: string; owner: SessionOwnerRef; kind: "not-resumed" | "check-message" }
interface RestartResumeList {
    id: string; // random, new per commit
    entries: (RestartResumeEntry & { tried: boolean })[];
    reports: RestartReport[];
}
class RestartResumeFile { // one serialized writer, shared with the resumer
    read(): Promise<RestartResumeList | null>; // the active list only
    /** Both do nothing when the active list has another id, checked in the tick of the file operation. */
    update(id: string, change: (list: RestartResumeList) => RestartResumeList): Promise<void>;
    removeList(id: string): Promise<void>;
    writePending(list: RestartResumeList): Promise<void>; // "<file>.pending", atomic, mode 0600
    activatePending(): void; // renameSync over the active file
    clearActive(): void;     // unlinkSync; a missing file is fine
    discardPending(): Promise<void>;
    removeAll(): Promise<void>; // active and pending
}

// restart-coordinator.ts
type RestartCommitResult =
    | { outcome: "committed" }
    | { outcome: "not-ready"; status: RestartWaitStatus }
    | { outcome: "save-failed"; message: string };
interface RestartCoordinator {
    begin(waitId: string): Promise<RestartWaitStatus>;
    status(): Promise<RestartWaitStatus>;
    cancel(waitId: string): Promise<{ outcome: "cancelled" | "committed" }>; // also for an id it never saw, so a late begin or commit is refused
    commit(waitId: string, opts: { force: boolean; withoutList: boolean }): Promise<RestartCommitResult>;
    onShutdownRequest(): void; // an ordinary quit, unless a commit already won
    onSessionsStopped(): Promise<void>; // called by shutdown after prepareForShutdown
}

// SessionLifecycle
setLaunchFence(on: boolean): void; // unpublished launches fail their checks as in shutdown
// DataDirGate
run<T>(work: () => Promise<T>, label?: string): Promise<T>;
oldestInFlight(): { label: string; since: string } | null;
close(timeoutMs: number, opts?: { message?: string; keepClosed?: boolean }): Promise<boolean>;
```

What blocks:
- A chat's state is its `ChatActivity.state`. When that is null and `max(0, commands - its live registered dev servers) + other` is above 0, it is `background`.
- Schedule runs in progress, and any request the gate counts. The guards pass the message type or path as the label. The restart routes are ungated, so polling doesn't count itself.

`begin` sets both holds (chats, schedules). Whenever the chats' hold ends, `resumer.unpause()` is called after `setSendingHeld(false)`: a chat still on its way back waits for that, because `continueAfterRestart` answers `paused` while sending is held. It is refused while the gate is closed for a data folder change. `cancel` releases them and never touches the active list, which may belong to a resume still going on.

`commit`, in this order:
1. Without force, answer `not-ready` if anything blocks.
2. Close the gate: up to 2 s, with force up to 5 s and `keepClosed`. A timeout without force → `not-ready`. The message for refused requests is `Taskflow is restarting. Try again in a moment.`
3. `resumer.pause()` (Section 4). It takes effect at once; don't await what it returns here.
4. Wait up to 2 s in total for queue writes, issued driver sends, and the promise from `pause()`. Without force, check step 1 again.
5. `setLaunchFence(true)`, build the list and write it as pending. Launches re-check the fence in the tick they publish, so none can appear after the list.
6. In one tick:
   - without force, check step 1 again;
   - build the list again; if it differs from the written one, go back to step 5, and after three tries answer `save-failed`;
   - `activatePending()`;
   - call `beginStopping()` on the manager: nothing more goes to an agent, not even a send that was reserved, and a turn that starts anyway is named by `turnsStartedWhileStopping()`. There is no way back from it. `prepareForShutdown` calls it too, but only after other steps;
   - start `shutdown(0)`.

   Then answer `committed`.

With `withoutList`, step 5 writes nothing and step 6 calls `clearActive()` instead of `activatePending()`. In both cases a file error in step 5 or 6 answers `save-failed`, and the active list is untouched.

There is one commit at a time. A repeated `commit` with the same `waitId` waits for the one in progress and gets its answer; if that is `not-ready` and the new one has `force`, it then runs itself.

**One point of no return.** A `cancel`, or an ordinary shutdown request, that arrives before step 6 wins. Every outcome other than `committed` undoes the steps taken: fence off, resumer unpaused, gate open, pending file deleted, wait holds back as they were. After step 6 the restart has won: `cancel` and a repeated `commit` answer `committed`, and a shutdown request only reports progress and leaves the list alone.

The list:
- Every chat that is live or starting at step 5. `cutOff` is `turnActive`, or background work left after the dev-server rule, or `sendUnconfirmed` when `hasTurns`. A starting chat is never cut off. `queueHeld` is the activity's `queueHeld`, or true with `sendUnconfirmed`, so nothing overtakes that message. Such a chat also gets a `check-message` report.
- `heldChats`: live chats started by this one during the wait that have had no turn.
- `resumer.unfinishedEntries()` are carried over and replace the live entry for the same chat, unless that chat is `stopped`: then the live entry counts, with its queue on hold. A carried entry becomes `cutOff` when the live one is: the owner may have started a turn before the chat's hand-off. `resumer.openReports()` are carried over too, without duplicates.
- `onSessionsStopped` writes the list once more if `turnsStartedWhileStopping()` names a chat that isn't `cutOff` yet (a chat's own timer fired in the last moment). It changes nothing else: holds caused by stopping the chats don't count. If that write fails, the first list stands.
- An ordinary quit removes both files before the process exits.
- A leftover pending file is deleted at boot. A missing or broken list reads as null, and a broken one is logged.

- [ ] **Step 1: Failing tests.** One per rule above, with fake manager, scheduler, dev servers, gate, resumer and shutdown. Also:
  - One background command and one live dev server → doesn't block; two commands → blocks. A dead dev server cancels nothing.
  - A turn starts while the pending file is being written → `not-ready`, no shutdown, no list, sends still held. With force → committed with `cutOff: true`.
  - A turn starts after step 6 → the final list has `cutOff: true` for it.
  - A request that hangs → a `request` blocker with its label; repeated commits stay `not-ready` and the gate is open after each.
  - Cancel in each of steps 2–5 → `cancelled`, everything undone, an older active list unchanged. Cancel after step 6 → `committed`.
  - An ordinary shutdown request in step 5 → the commit answers `not-ready`, no list left. After step 6 → the list stays.
  - With force, a turn finishes during the write → the final list has `cutOff: false`. A turn fails during the write → `queueHeld: true` in the file before it is activated. A list that changes during every write → `save-failed`, everything undone.
  - The same `commit` sent twice while the first is writing → one shutdown, both answered `committed`; with the first ending `not-ready`, both say so.
  - A chat resumed from an older list, then stopped by the owner before its hand-off → the new list has `cutOff: false`, `queueHeld: true`.
  - An older list's `removeList` running after `activatePending()` → the new list stays.
  - `withoutList` after a `save-failed` → committed, no list. `withoutList` cancelled in step 5 → the older active list is still there.
  - `pause()` never settles → step 4 ends after 2 s.
  - The list can't be written → `save-failed`, chats still held, requests accepted again.
  - Codex send unconfirmed: chat with turns → `cutOff`, `queueHeld` and a report; chat without turns → `queueHeld` and the report. With B queued behind the unconfirmed A, a restart sends neither.
- [ ] **Step 2: Failing test with the real lifecycle:** a create paused just before it publishes while a forced commit times out → the create fails, no session is left, and it isn't in the list. A resume paused at the same point → the chat stays `interrupted` and is in the list.
- [ ] **Step 3:** Implement, tests pass. **Step 4:** Commit `feat(backend): wait for chats before a restart`.

## Task 3.3: Routes and shutdown

**Files:** Create `packages/backend/src/api/routes/restart-routes.ts`. Modify `api/routes.ts`, `api/routes/session-routes.ts`, `api/routes/settings-routes.ts` (the shutdown route), `data-dir-gate.ts` (ungated path), `index.ts`; the SDK-agent and mobile path rules in `ws/auth.ts` if they need it.

**Produces:**
- `GET /api/system/restart` → `RestartWaitStatus`
- `POST /api/system/restart` with `{ action: "wait" | "cancel" | "commit", waitId: string, force?: boolean, withoutList?: boolean }` → `wait`: status; `cancel`: its result; `commit`: `RestartCommitResult` with 200, 409 (`not-ready`) or 500 (`save-failed`); anything else → 400
- `POST /api/system/shutdown` calls `onShutdownRequest()` first. Its request and reply don't change.
- `POST /api/sessions` from an SDK chat while sending is held → the usual 201 body plus `notice`: `Taskflow is about to restart. The new chat starts afterwards. End your turn now instead of waiting for it.`

In `index.ts`, `shutdown` calls `onSessionsStopped()` after `prepareForShutdown()`, limited to 2 s. SIGINT and SIGTERM call `onShutdownRequest()` too. If Section 1 asked for longer limits, apply them here for a committed restart only.

- [ ] **Step 1: Failing tests** over a real HTTP server, as in `handlers/__tests__/session-sdk.test.ts`: phone and `sdk-agent` tokens get 403 on both methods; wait, status, cancel and commit work with the local token; the routes still answer while the gate is closed; the reply `committed` arrives before the server stops; the `notice` appears only while held.
- [ ] **Step 2: Failing shutdown test:** commit → the process exits by itself and the file lists the live chats. Commit, then a shutdown request → the list stays. Shutdown with no commit → no file, even if one was left from before.
- [ ] **Step 3:** Implement, tests pass. Check that `taskflow-cli agent run` (both `taskflow-cli.sh` and `taskflow-cli-bin.ts`) prints the `notice`.
- [ ] **Step 4:** Commit `feat(backend): restart routes and resume list`.
