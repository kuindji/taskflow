# Section 3: The wait

## Task 3.1: Schedules can be held

**Files:** Modify `packages/backend/src/services/scheduler-service.ts`; test in `packages/backend/tests/services/scheduler-service.test.ts`.

**Produces:** `setHeld(held: boolean): void`, `listRuns(): { scheduleId: string; sessionId: string | null; since: string | null }[]` (runs in progress, being launched, or checking their condition).

- [ ] **Step 1: Failing tests.** Held and due → no spawn, `nextRunAt` and `lastError` unchanged; release → it runs once. "Run now" while held → rejects with `Taskflow is about to restart. Run it again afterwards.` A run already going appears in `listRuns()` and can finish. A new service instance runs a schedule whose `nextRunAt` passed while held.
- [ ] **Step 2:** Implement, tests pass. **Step 3:** Commit `feat(schedules): hold due runs while a restart is pending`.

## Task 3.2: The coordinator

**Files:** Create `packages/backend/src/services/restart-coordinator.ts`, `packages/backend/src/services/restart-resume-file.ts`, tests beside the other service tests. Modify `packages/shared/src/types/restart.ts`, `config.ts` (`restartResumeFile: join(BASE_DIR, "restart-resume-<instanceId>.json")`), `data-dir-gate.ts`.

**Produces:**

```ts
// shared/types/restart.ts
type RestartBlocker =
    | { kind: "chat"; sessionId: string; label: string; owner: SessionOwnerRef; state: ChatBusyState; since: string | null }
    | { kind: "schedule"; scheduleId: string; name: string; since: string | null };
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
    cutOff: boolean;
    queueHeld: boolean;
    queued: boolean;
    unread: boolean;
    startedBySessionId: string | null;
    heldChats: string[];
}
type StoredResumeEntry = RestartResumeEntry & { tried: boolean };
class RestartResumeFile { // one serialized writer, shared with the resumer
    read(): Promise<StoredResumeEntry[]>;
    write(entries: StoredResumeEntry[]): Promise<void>;
    update(change: (entries: StoredResumeEntry[]) => StoredResumeEntry[]): Promise<void>;
    remove(): Promise<void>;
}

// restart-coordinator.ts
type RestartCommitResult =
    | { outcome: "committed" }
    | { outcome: "not-ready"; status: RestartWaitStatus }
    | { outcome: "save-failed"; message: string };
interface RestartCoordinator {
    begin(waitId: string): Promise<RestartWaitStatus>; // same id again: undoes a commit, keeps waiting
    status(): Promise<RestartWaitStatus>;
    cancel(waitId: string): Promise<void>; // also for an id it never saw, so a late begin or commit is refused
    commit(waitId: string, opts: { force: boolean }): Promise<RestartCommitResult>;
    onShutdown(): Promise<void>; // committed: refresh the list; otherwise remove the file
}
```

Rules:
- A chat's blocker state is its `ChatActivity.state`. When that is null and `max(0, commands - its live registered dev servers) + other` is above 0, it is `background`.
- `begin` sets both holds. `cancel` releases them, reopens the gate if the coordinator closed it, undoes a commit and removes the file.
- `commit`, in this order:
  1. Without force, answer `not-ready` if there are blockers.
  2. Close `DataDirGate` so requests in progress finish: up to 5 s, with force up to 10 s. On a timeout without force, reopen it and answer `not-ready`. With force it stays closed.
  3. Ask the resumer to stop taking new chats (`pause()`, Section 4).
  4. Wait up to 2 s for queue writes in flight. Without force, check blockers again.
  5. Write the resume file. If that fails, undo steps 2 and 3, keep the holds, and answer `save-failed`.
  6. Answer `committed`. A `cancel` or `begin` that arrived during any step wins: undo, and answer `not-ready`.
- After a commit nothing new gets in: the gate stays closed until the process exits or the commit is undone. Both holds are on after a commit, even without `begin`.
- `DataDirGate.close` takes options `{ message?: string; keepClosed?: boolean }`. The message for refused requests is `Taskflow is restarting. Try again in a moment.` The gate must cover `createSession` calls that don't come from a request (flows, remote agent).
- `begin` is refused while the gate is closed for a data folder change.
- The list holds every live chat. `cutOff` is `turnActive`, or background work left after the dev-server rule. `heldChats` are live chats started by this one during the wait that have had no turn. Entries the resumer hasn't finished are carried over unchanged through its `unfinishedEntries()`; they win over a live entry for the same chat.
- `onShutdown` after a commit takes the list again, because a chat's own timer may have started a turn. If that write fails, the list from the commit stands. On an ordinary quit it removes the file, so nothing resumes by itself.
- The file is written atomically with mode 0600. A missing or broken file reads as empty, and a broken one is logged.

- [ ] **Step 1: Failing tests.** One per rule above, with fake manager, scheduler, dev servers and gate. Also: a chat with one background command and one live dev server doesn't block; with two commands it does. A dead dev server doesn't cancel anything. `cancel` after `commit` lets a held chat's queue move and removes the file. A forced commit whose gate timed out still refuses a create and a send afterwards. The file can't be written → `save-failed`, chats still held, nothing refused by the gate. A `cancel` during a slow commit → no file, not committed, and a second commit with the same id is refused. An unused chat whose queue write hangs → `cutOff: false`.
- [ ] **Step 2:** Implement, tests pass. **Step 3:** Commit `feat(backend): wait for chats before a restart`.

## Task 3.3: Routes and shutdown

**Files:** Create `packages/backend/src/api/routes/restart-routes.ts`. Modify `api/routes.ts`, `api/routes/session-routes.ts`, `data-dir-gate.ts` (ungated path), `index.ts`; the SDK-agent and mobile path rules in `ws/auth.ts` if they need it.

**Produces:**
- `GET /api/system/restart` → `RestartWaitStatus`
- `POST /api/system/restart` with `{ action: "wait" | "cancel" | "commit", waitId: string, force?: boolean }` → status; `commit` → `RestartCommitResult` with 200, 409 (`not-ready`) or 500 (`save-failed`); anything else → 400
- `POST /api/sessions` from an SDK chat while sending is held → the usual 201 body plus `notice`: `Taskflow is about to restart. The new chat starts afterwards. End your turn now instead of waiting for it.`

In `index.ts`, `shutdown` calls `onShutdown()` before `prepareForShutdown()`. It never blocks shutdown for more than 2 s. If Section 1 asked for longer limits, apply them here for a committed restart only.

- [ ] **Step 1: Failing tests** over a real HTTP server, as in `handlers/__tests__/session-sdk.test.ts`: phone and `sdk-agent` tokens get 403 on both methods; wait, status, cancel and commit work with the local token; the routes still answer while the gate is closed; the `notice` appears only while held.
- [ ] **Step 2: Failing shutdown test:** commit then shut down → the file lists the live chats. Shutdown without a commit → no file, even if one was left from before.
- [ ] **Step 3:** Implement, tests pass. Check that `taskflow-cli agent run` (both `taskflow-cli.sh` and `taskflow-cli-bin.ts`) prints the `notice`.
- [ ] **Step 4:** Commit `feat(backend): restart routes and resume list`.
