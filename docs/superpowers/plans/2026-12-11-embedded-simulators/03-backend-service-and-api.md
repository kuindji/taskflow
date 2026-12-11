# Section 3: `SimTabService`, stream gateway, HTTP/WS API, cleanup, and graceful quit

**Goal:** Build the single-path lifecycle service, backpressure-safe stream gateway with held-input cleanup, HTTP/WS APIs, archive/delete hooks, and cross-platform graceful shutdown from Electron and TUI.

## Tasks

### 3.1 Extract shared `resolveTabScope` helper

- Create `packages/backend/src/api/routes/scope-helpers.ts` exporting `resolveTabScope(req: Request, kind: unknown, onError: (msg: string) => Error): TabScope`.
- Reuse it in both `browser-routes.ts` and `sim-routes.ts`.

### 3.2 Implement `SimTabService` (`packages/backend/src/services/sim/sim-tab-service.ts`)

- In-memory registry of live sim tabs + target reservation map `reservedTargets: Map<string, string>` (key `${platform}:${deviceTarget}` -> `tabId`) + `closingPromises: Set<Promise<void>>` tracking every in-flight teardown until `driver.shutdown()` settles.
- Dependencies: `{ broadcast, isOwnerActive, createDriver, listDevices, resolveDevice, ownerPollIntervalMs?: number }`.
- Tracks `shuttingDown = false` (set immediately when `closeAll()` begins; any subsequent `open()` throws `SimUnavailableError("Backend is shutting down")`).
- **Single-path lifecycle (`open` + `teardown`):**
  - `open(input)`:
    1. Rejects if `shuttingDown`, invalid platform, or empty `device`.
    2. Checks `isOwnerActive(scope)` (must return false for missing/archived tasks AND for projects with `hidden === true`, AND for tasks whose project has `hidden === true`).
    3. Resolves device target asynchronously (`resolveDevice`).
    4. Awaits `isOwnerActive(scope)` again after async resolution, then **synchronously** checks `if (shuttingDown) throw new SimUnavailableError(...)` immediately before mutating `reservedTargets` or registering the session (no `await` between the `shuttingDown` check and registration).
    5. Atomically reserves `${platform}:${deviceTarget}` in `reservedTargets` (throws `SimTabConflictError` with existing tab id if already reserved, including while a previous close is still tearing down!).
    6. Creates `SimTab` (`state: "booting"`), creates the cancellable `SimDriverHandle` **before** calling `start()`, attaches `onFrame` and `onStateChange` listeners **before** `start()`, inserts session into registry, and broadcasts `MSG.SIM_TABS_LIST`.
    7. Awaits `driver.start()`.
       - If `close(id)` or `closeAll()` was called while `start()` was pending, `teardown(session)` is already running/done; `open()` throws a clean cancellation/not-found error without leaving any leaked process or reservation.
       - If `start()` throws, routes through `teardown(session)` (waiting for full cleanup and reservation release) and rethrows.
    8. Updates tab with `{ deviceId, width, height, rotation, state: "ready" }` and broadcasts `MSG.SIM_TABS_LIST`.
  - Unified `teardown(session, opts?: { deadlineMs?: number })`:
    - Deduplicated per session via `session.teardownPromise`, and registered in `closingSessions: Map<SimSession, Promise<void>>` until its `finally` block completes so `closeAll()` can tighten the deadline on already-closing sessions and await them all!
    - If `session.teardownPromise` is already running and `opts?.deadlineMs` is provided, calls `session.driver.shutdown({ deadlineMs: opts.deadlineMs })` to tighten the in-flight teardown timer before returning `session.teardownPromise`.
    - Removes tab from visible registry immediately, notifies stream gateway to close viewer sockets (which also releases any held viewer inputs before driver shutdown), broadcasts `MSG.SIM_TABS_LIST`.
    - Awaits `driver.shutdown(opts)` (guaranteed to run on user close, CLI close, startup failure, unexpected driver crash/exit, owner archive/delete, and backend shutdown).
    - Releases `reservedTargets` entry and deletes from `closingSessions` ONLY inside `finally` after `driver.shutdown` settles!
  - **Cross-instance owner revalidation:** while at least one live task- or project-scoped sim tab exists, runs a lightweight periodic timer (`ownerPollIntervalMs`, default `5000`, `unref()`'d) that calls `isOwnerActive(tab.scope)` against shared on-disk project/task state and routes any invalidated tab through `teardown(session)`. Stopped automatically when the registry becomes empty or on `closeAll()`.
  - Driver `onStateChange` handling:
    - `"ready"` -> updates tab state and geometry, broadcasts `MSG.SIM_TABS_LIST` and stream state event.
    - `"error"` -> if not tearing down, updates tab state/error and broadcasts; if fatal/process exited, routes through `teardown(session)`.
    - `"closed"` -> routes through `teardown(session)` (ensures an iOS helper crash still runs `simctl shutdown` if boot was owned, and an unexpected Android process exit removes the tab and releases the AVD reservation).
  - `close(id, opts?)`: looks up session, invokes `teardown(session, opts)`, returns `true` (or `false` if unknown).
  - `closeForOwner(owner: { taskId: string } | { projectId: string } | { taskIds: string[]; projectId?: string })`: runs `teardown` in parallel for all matching tabs via `Promise.allSettled`.
  - `closeAll()`: sets `shuttingDown = true`, stops the owner revalidation timer, computes one shared quit deadline `deadlineMs = now() + 5500`, invokes `teardown(session, { deadlineMs })` for every active, booting, **and already-closing** session in `closingSessions`, and awaits `Promise.allSettled(allTeardowns)` so active and already-closing drivers both escalate and finish cleanly within the 5.5s quit deadline (fitting comfortably inside the launchers' 7s grace wait).

### 3.3 Implement `SimStreamGateway` (`packages/backend/src/services/sim/sim-stream-gateway.ts`)

- Handles WebSocket connections for `/sim/:tabId/stream` (`SocketData`: `{ kind: "sim"; tabId: string; connId: string }`).
- Per-viewer state: `{ ws, needsFlush: boolean, touchDown: { x: number; y: number; geometryEpoch: number } | null, heldKeys: Map<string, string> }`.
- `open(ws)`:
  - Validates `tabId` exists in `SimTabService`; otherwise closes with code `4404`.
  - Sends current JSON `state` event and immediately sends the latest cached binary frame if present.
- Frame delivery & `drain(ws)`:
  - Encodes `SimFrame` once (`encodeSimFrame`).
  - For each viewer: if `ws.getBufferedAmount() > 256 * 1024`, marks `viewer.needsFlush = true` and skips sending now; otherwise sends and sets `viewer.needsFlush = false`.
  - On `drain(ws)` (dispatched from `ws/server.ts`), if `viewer.needsFlush`, sends the tab's latest cached frame and clears `needsFlush` so the final frame of a static screen is never lost.
- `message(ws, data)`:
  - Validates JSON `SimInputMessage` strictly (bounds-checked numbers, allowed enums).
  - Updates `viewer.touchDown` on `touch` (`down`/`move`/`up`) and `viewer.heldKeys` on `key` (`down`/`up`), then forwards to `simTabService.sendInput(tabId, msg)`.
- `close(ws)` and `closeTabViewers(tabId)`:
  - Releases any held inputs on that viewer (`touch: up` at last point, `key: up` for each held key) before removing the viewer so tab switches, split moves, or disconnects never strand touch or modifier state in the guest.

### 3.4 Wire routes, WS handlers, server upgrade, archive/delete hooks, and graceful quit

- `packages/backend/src/api/routes/sim-routes.ts`:
  - `GET /api/sim/devices`
  - `POST /api/sim/tabs`
  - `GET /api/sim/tabs`
  - `DELETE /api/sim/tabs/:id`
  - Maps `SimTabInputError -> 400`, `SimTabNotFoundError -> 404`, `SimTabConflictError -> 409`, `SimUnavailableError -> 503`.
- `packages/backend/src/handlers/sim.ts`:
  - `MSG.SIM_TABS_LIST` -> `simTabService.list()`
  - `MSG.SIM_TAB_CLOSE` -> `simTabService.close(id)` (throws `SimTabNotFoundError` if false)
- `packages/backend/src/ws/server.ts`:
  - Handle `/sim/` paths **before** the generic app WebSocket upgrade (mirroring `/cdp/`):
    - Match `/^\/sim\/([^/]+)\/stream$/`: upgrade with `{ kind: "sim", tabId: match[1], connId: randomUUID() }` and `headers: upgradeHeaders(req)`.
    - Any other `/sim/` path returns `404` explicitly (never falls through to generic app upgrade).
  - Dispatch `open`, `message`, `close`, and `drain` for `ws.data.kind === "sim"` to `simStreamGateway`.
  - Extend Bun per-request timeout:
    - `POST /api/sim/tabs`: `server.timeout(req, 120)`
    - `DELETE /api/sim/tabs/:id`: `server.timeout(req, 30)`
    - `PATCH /api/projects/:id`, `DELETE /api/projects/:id`, `POST /api/tasks/:taskId/archive`: `server.timeout(req, 30)` (so inline simulator teardown never hits Bun's 10s idle timeout).
- Owner cleanup hooks:
  - Task delete & archive: `packages/backend/src/api/routes/task-routes.ts` and `packages/backend/src/handlers/task.ts` (including subtasks).
  - Project delete **AND project archive (`hidden === true`)**: `packages/backend/src/api/routes/project-routes.ts` and `packages/backend/src/handlers/project.ts` (closing both project-scoped tabs AND all of that project's task-scoped tabs).
  - Owner check in `packages/backend/src/index.ts`: `isSimOwnerActive(scope)` checks `!project.hidden` for project scope, and for task scope checks task exists, `task.status !== "archived"`, AND its project exists with `!project.hidden`.
- Cross-platform graceful shutdown:
  - Add authenticated `POST /api/system/shutdown` route in `packages/backend/src/api/routes/system-routes.ts` (or `index.ts`) that replies `{ ok: true }` and invokes `shutdown(0)` (calling `await simTabService.closeAll()`).
  - Update `electron/src/backend-manager.ts` (`stopBackendGracefully(): Promise<void>`) and `electron/src/main.ts` (`before-quit`): ALWAYS intercept `before-quit` with `event.preventDefault()` when an owned backend is running (even when no window bounds save is pending!), `await` window save + `stopBackendGracefully()`, and then call `app.exit(0)`. Inside `stopBackendGracefully()`: send `POST /api/system/shutdown` with Bearer token and a 1500ms HTTP timeout, await child exit up to 7000ms total; if the child is still alive after 7000ms, escalate explicitly to `child.kill("SIGKILL")` on POSIX (or `child.kill()` on Windows) rather than sending a redundant `SIGTERM` that a wedged `shutdown()` re-entry guard would ignore.
  - Update `packages/tui/src/backend/manager.ts` (`stop(): Promise<void>`), `packages/tui/src/opentui/machine-session.ts`, and `packages/tui/src/opentui/entry.ts`: make `stop()` async (if handshake port + token exist, send `POST /api/system/shutdown` with 1500ms HTTP timeout, await child exit up to 7000ms total, and escalate to `SIGKILL` on POSIX if still alive; if pre-handshake with no port/token yet, preserve the existing immediate kill + reaper path), and `await` shutdown all the way through `machine-session.ts` and `entry.ts` before calling `process.exit()`.
  - Add unit tests covering Electron quit orchestration, TUI async stop (pre-handshake kill/reaper, post-handshake graceful shutdown, and wedged-backend `SIGKILL` escalation), `SimTabService.closeAll()` tightening and awaiting already-closing sessions, and cross-instance owner revalidation.

## Tests

- `packages/backend/tests/services/sim/sim-tab-service.test.ts`: pauseable fake start/shutdown driver testing: open -> ready, duplicate conflict (409), close-during-boot, open-during-teardown blocked until teardown finishes, driver crash triggers teardown, archive/delete of task and project (including `hidden: true` project archive closing task-scoped sims!), rejected open on hidden project, open during `closeAll()`, and `closeAll()` ceiling.
- `packages/backend/tests/services/sim/sim-stream-gateway.test.ts`: state + cached frame replay on open, backpressure skip + `drain` flush of latest frame, input validation, held touch/key automatic release on viewer close, tab close disconnects viewers.
- `packages/backend/tests/api/sim-routes.test.ts`: HTTP routes, status codes, scope headers.
- `packages/backend/src/ws/server.test.ts`: add tests for valid `/sim/:tabId/stream` upgrade with `taskflow` auth protocol, rejected unauthenticated upgrade, and explicit 404 on malformed `/sim/...` paths.

## Verification

- `bun test packages/backend/tests packages/backend/src/ws/server.test.ts` passes.
- `bun run --filter @taskflow/backend typecheck` passes.
