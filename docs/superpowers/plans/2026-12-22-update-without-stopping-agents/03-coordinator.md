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
class RestartResumeFile { read(): Promise<RestartResumeEntry[]>; write(entries: RestartResumeEntry[]): Promise<void> }

// restart-coordinator.ts
interface RestartCoordinator {
    begin(): Promise<RestartWaitStatus>;   // calling it twice is harmless
    status(): Promise<RestartWaitStatus>;
    cancel(): Promise<void>;
    commit(opts: { force: boolean }): Promise<{ committed: boolean; status: RestartWaitStatus }>;
    saveResumeList(): Promise<void>;       // does nothing unless committed
}
```

Rules:
- A chat's blocker state is its `ChatActivity.state`. When that is null and `max(0, commands - its live registered dev servers) + other` is above 0, it is `background`.
- `begin` sets both holds. `cancel` releases them, reopens the gate if the coordinator closed it, and clears `committed`.
- `commit` without force: refuse if there are blockers; close `DataDirGate` for up to 5 s so requests in progress finish; if they don't, refuse; check blockers again and reopen the gate if there are any. With force: close the gate for up to 10 s and commit either way. Both holds are on after a commit, even without `begin`.
- `DataDirGate.close` takes an optional message for refused requests: `Taskflow is restarting. Try again in a moment.`
- `begin` is refused while the gate is closed for a data folder change.
- `saveResumeList` lists every live chat. `cutOff` is true for states `needs-you`, `working` and `background`. `heldChats` are live chats started by this one during the wait that have had no turn. Entries the resumer hasn't tried yet are kept (Section 4 passes them in through a `pendingEntries()` dependency).
- The file is written atomically with mode 0600. A missing or broken file reads as empty, and a broken one is logged.

- [ ] **Step 1: Failing tests.** One per rule above, with fake manager, scheduler, dev servers and gate. Also: a chat with one background command and one live dev server doesn't block; with two commands it does. A dead dev server doesn't cancel anything. `cancel` after `commit` lets a held chat's queue move. `saveResumeList` without a commit writes nothing.
- [ ] **Step 2:** Implement, tests pass. **Step 3:** Commit `feat(backend): wait for chats before a restart`.

## Task 3.3: Routes and shutdown

**Files:** Create `packages/backend/src/api/routes/restart-routes.ts`. Modify `api/routes.ts`, `api/routes/session-routes.ts`, `data-dir-gate.ts` (ungated path), `index.ts`; the SDK-agent and mobile path rules in `ws/auth.ts` if they need it.

**Produces:**
- `GET /api/system/restart` → `RestartWaitStatus`
- `POST /api/system/restart` with `{ action: "wait" | "cancel" | "commit", force?: boolean }` → status; `commit` → 200 `{ committed: true, status }` or 409 `{ committed: false, status }`; unknown action → 400
- `POST /api/sessions` from an SDK chat while sending is held → the usual 201 body plus `notice`: `Taskflow is about to restart. The new chat starts afterwards. End your turn now instead of waiting for it.`

In `index.ts`, `shutdown` calls `saveResumeList()` before `prepareForShutdown()`. A write error is logged and shutdown goes on. If Section 1 asked for longer limits, apply them here for a committed restart only.

- [ ] **Step 1: Failing tests** over a real HTTP server, as in `handlers/__tests__/session-sdk.test.ts`: phone and `sdk-agent` tokens get 403 on both methods; wait, status, cancel and commit work with the local token; the routes still answer while the gate is closed; the `notice` appears only while held.
- [ ] **Step 2: Failing shutdown test:** commit then shut down → the file lists the live chats. Shutdown without a commit → no file.
- [ ] **Step 3:** Implement, tests pass. Check that `taskflow-cli agent run` (both `taskflow-cli.sh` and `taskflow-cli-bin.ts`) prints the `notice`.
- [ ] **Step 4:** Commit `feat(backend): restart routes and resume list`.
