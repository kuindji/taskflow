# Section 3: Service, wiring and popover

One commit at the end of Task 8: the shared type changes on both sides at once.

### Task 7: The service

**Files:**
- Modify: `shared/src/types/dev-server.ts`, `shared/src/types/restart.ts` (comment on `devServers`: "Servers that run in a live chat's background commands and stop with it.")
- Create: `backend/src/services/server-scanner.ts`
- Rewrite: `backend/src/services/dev-server-service.ts`, `backend/tests/services/dev-server-service.test.ts`
- Delete: `backend/src/services/dev-server-store.ts`, `backend/tests/services/dev-server-store.test.ts`, `backend/tests/config/dev-servers-file.test.ts`; `devServersFile` in `backend/src/config.ts`; `createRegisteredProcessCheck` and its tests if nothing else uses it
- Test: `backend/tests/services/server-scanner.test.ts` (create), `backend/tests/handlers/dev-server.test.ts`

**Interfaces:**

```ts
// shared
interface DevServer {
    /** `<pid>-<start second>`, so a reused pid is another server. */
    id: string;
    pid: number;
    ports: number[];
    command: string;
    folder?: string;
    /** ISO timestamp. */
    startedAt: string;
    sessionId: string;
    /** Neither for the master workspace. */
    projectId?: string;
    taskId?: string;
}

// server-scanner.ts
interface ServerScan { servers: (FoundServer & { cwd?: string })[];
    /** By session: one server's pid for each settled server command. */
    serverCommands: Map<string, number[]>;
    /** When the next port or command reaches the settle time; null when none is waiting. */
    settlesInMs: number | null }
function createServerScanner(deps?: { table?; launch?; ports?; workingDirs?; now?; platform?; backendPid? }): { scan(): Promise<ServerScan> };

// dev-server-service.ts
interface DevServerService {
    /** Scans, then gives the list. */
    list(): Promise<DevServer[]>;
    /** From the last scan. */
    countServerCommands(sessionId: string): number;
    /** From a new scan. Empty when it fails or takes over 500 ms, so that a restart waits. */
    listServerCommandPids(sessionIds: ReadonlySet<string>): Promise<Map<string, number[]>>;
    stop(id: string): Promise<DevServerStopResult>;
    dispose(): void;
}
interface DevServerServiceDeps {
    scanner: { scan(): Promise<ServerScan> };
    resolveOwner(mark: SessionMark): Promise<{ projectId?: string; taskId?: string; roots: string[] } | null>;
    /** False: the timer skips its scan. */
    isNeeded(): boolean;
    broadcast(event: WsEvent): void;
    onChange?(): void;
    stopProcess?: StopProcess;
    pidExists?(pid: number): boolean;
}
```

- [ ] **Step 1: Write the failing scanner tests** with fakes and a set clock:
  - A port first seen at 0 is absent at 0 (`settlesInMs` 15000) and at 14 999, and present at 15 000 (`settlesInMs` null).
  - Losing the port for one scan, or the same pid with another start second, starts the 15 seconds again.
  - A second port of a listed server appears after its own 15 seconds; the server stays.
  - A server command counts after its root (pid and start second) was one in every scan for 15 000 ms. A command that is work in one scan between starts again. One that stops qualifying is gone in that same scan.
  - A command and its port that appear together settle together, so nothing waits 30 seconds.
  - No candidates: `ports` isn't called. Platform `linux`: empty, and `table` isn't called.
  - `workingDirs` is asked once per server, not on every scan. Its failure leaves `cwd` out and doesn't fail the scan.
  - `ports` rejects: `scan` rejects, and the seen times stay.
- [ ] **Step 2: Write the failing service tests** with a fake scanner and fake timers:
  - `list()` maps a found server to a `DevServer` with `describeCommand` and `describeFolder`; `startedAt` is the start second as ISO.
  - `resolveOwner` returning null leaves the server out of the list.
  - A scan that changes nothing neither broadcasts nor calls `onChange`; a changed list does both; only changed server commands call `onChange`.
  - A failing scan: `list()` gives the previous list, nothing is broadcast, `countServerCommands` is unchanged, and the timer goes on.
  - Two `list()` calls at once share one scan.
  - The timer scans every 10 000 ms, after `settlesInMs` when that is sooner, and not while `isNeeded()` is false. It keeps checking, and scans again once `isNeeded()` is true. `dispose()` ends it.
  - `listServerCommandPids` awaits a scan that starts after the call (not one already running); calls that arrive meanwhile share that next scan. The 500 ms include waiting for the running one: the restart client gives up on an answer after 2 s, and a commit looks up several times. A rejected scan, and one that never ends, give an empty map; `countServerCommands` keeps its last value.
  - `countServerCommands` and `listServerCommandPids` leave out pids for which `pidExists` is false.
  - `stop`: calls `stopProcess(stop.pid, <stop.startedSec as ISO>)`. `failed` gives `{ ok: false, error }` and keeps the entry; other outcomes give `{ ok: true }`, take it off the list and broadcast. An unknown id gives `{ ok: true }` without a signal. A scan that began before the stop doesn't bring the entry back.
- [ ] **Step 3:** Run both. Expected: FAIL.
- [ ] **Step 4:** Implement both files.
- [ ] **Step 5: Wire `backend/src/index.ts`.**
  - `isNeeded`: `server.clientCount() > 0 || sdkSessionManager.hasBackgroundCommands()`. The new method goes over all live sessions, internal (scheduled) ones included, and looks at what the driver reports before servers are taken off. `listActivity()` leaves internal sessions out. Test it in `sdk-session-manager.test.ts` with an internal session.
  - `resolveOwner`: `sessionLifecycle.getSessionOwner(mark.sessionId)`; a task gives its `projectId`. When it is null, use `mark.taskId` if that task exists, else `mark.projectId` if that project exists. A mark with neither ID: the owner this service last saw for the session, kept in memory, else the closed chat's owner (add `getClosedChatOwner(sessionId)` to the session lifecycle, next to `getSessionOwner`). A master owner gives `{ roots: [] }`. Nothing found gives null. Put this in a small function in `dev-server-service.ts` that takes the lookups, and test: live session, ended task session, ended project session, unknown IDs, closed master chat, closed master terminal seen before, unknown session without IDs. `roots`: the task's worktree path when enabled, and the project's path.
  - `countDevServers` → `countServerCommands`; `listDevServerPids: (ids) => devServerService.listServerCommandPids(ids)`; `dispose()` in `shutdown` next to `providerUpdates.dispose()`.
  - Update the comments that say "registered" in `sdk-session-manager.ts` and `restart-coordinator.ts`. Their logic stays.
- [ ] **Step 6:** Run the service, scanner, handler, `restart-coordinator` and `sdk-session-manager` tests. Expected: PASS. In the last two, only names and wording may change.

### Task 8: The popover

**Files:**
- Modify: `ui/src/stores/dev-server-store.ts`, `ui/src/components/sidebar/DevServerPopover.tsx`
- Test: `ui/src/stores/dev-server-store.test.ts`, `ui/src/components/sidebar/DevServerPopover.test.tsx`

- [ ] **Step 1: Write the failing tests.**
  - Store: entries without a `ports` array (an older Taskflow on another machine) are dropped, from the fetched list and from the event.
  - Row: title `expo start`; second line `:8086 · apps/journal · 2 hours ago`. Two ports read `:8086, :9000`. More than three read `:1, :2, :3 +2`. Without a folder: `:8086 · 2 hours ago`.
  - The header is "Running servers", the empty text "No servers running", the button's label and tooltip "Running servers".
  - A server without `projectId` is under "Master". Groups sort by `startedAt`.
  - Opening the popover calls `fetchDevServers` once for each live backend.
- [ ] **Step 2:** Run each file by itself. Expected: FAIL.
- [ ] **Step 3:** Implement. After a successful stop the entry is removed by `id` alone.
- [ ] **Step 4:** Run each file, then `RestartDialog.test.tsx`, then from the root `bun run typecheck`, `bun run lint`, `bun run build:ui`. Expected: PASS.
- [ ] **Step 5:** `git grep -niE "registeredAt|devServersFile|DevServerStore\b" -- packages`. Expected: hits only in `process-stopper` and the UI's own store name.
- [ ] **Step 6:** Commit `feat(servers): find running servers by scanning, not by registration`.
