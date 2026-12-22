# Section 2: Updating

## Task 2.1: The machine-wide lock

**Files:**
- Create: `packages/backend/src/services/provider-updates/update-lock.ts`, `__tests__/update-lock.test.ts`
- Modify: `packages/backend/src/services/process-stopper.ts` only if a factory for the current platform's `startTime(pid)` is needed

**Produces:**

```ts
interface UpdateLockRecord { type: AgentType; pid: number; startedSec: number | null }
interface UpdateLock {
    /** null: someone else holds it. */
    acquire(type: AgentType): Promise<{ setInstaller(pid: number): Promise<void>; release(): Promise<void> } | null>;
    /** The live holder, or null. Removes a stale file. */
    holder(): Promise<UpdateLockRecord | null>;
}
function createUpdateLock(file: string, deps?: { startTime?: (pid: number) => Promise<number | null>; pid?: number }): UpdateLock;
```

- File: `<baseDir>/provider-update.lock`, created with `O_EXCL`, holding the backend's own process until `setInstaller` replaces it (write-then-rename) with the installer's.
- Stale when the process is gone or its start time differs from `startedSec`, so a reused process id does not block updates for good. When start times cannot be read, a live process counts as the holder.
- Removing a stale file must not remove a fresh lock another backend just took: re-read and compare before unlinking, inside `acquireFileMutationLock(file)`. `release` does the same and only removes its own record.

- [ ] **Step 1: Failing tests:** a second `acquire` gets null; a dead process and a reused id are both stale; after `setInstaller`, a new lock object (a restarted backend) sees the installer as holder; `release` leaves someone else's record alone; two acquires racing over a stale file give exactly one winner.
- [ ] **Step 2:** Implement; tests pass; commit `feat(updates): lock for one update per machine`.

## Task 2.2: The runner

**Files:**
- Create: `packages/backend/src/services/provider-updates/update-runner.ts`, `__tests__/update-runner.test.ts`

**Produces:**

```ts
function runUpdateCommand(
    command: ProviderCommand,
    options: { logFile: string; onStarted: (pid: number) => Promise<void> },
): Promise<{ exitCode: number | null; output: string }>;
```

- `child_process.spawn` with `detached: true`, `unref()`, stdin ignored, and stdout and stderr both going to `logFile` as a file descriptor. Pipes would break the installer when the backend exits.
- Environment: `process.env` without `CLAUDECODE`, `CLAUDE_CODE_ENTRYPOINT` and `TASKFLOW_*`, plus `PATH: buildShellPath()`, `NO_COLOR=1`, then the command's own. Working directory: the home folder. Windows `.cmd` shims go through the shell as elsewhere in the repo.
- `output`: the last 4 KB, without ANSI sequences or carriage-return redraws, repeated spinner lines collapsed, at most the last 6 non-empty lines.
- A spawn error resolves with `exitCode: null` and the message.

- [ ] **Step 1: Failing tests** with small shell scripts: output and code are returned; a script that reads stdin ends; OpenCode-style spinner output becomes one line; a missing executable gives `null`; a script started from a child Bun process that then exits still writes its marker file.
- [ ] **Step 2:** Implement; tests pass; commit `feat(updates): run update commands`.

## Task 2.3: Service and requests

**Files:**
- Create: `packages/backend/src/services/provider-updates/provider-update-service.ts`, `__tests__/provider-update-service.test.ts`, `packages/backend/src/handlers/provider-updates.ts`
- Modify: `packages/backend/src/services/session-lifecycle.ts`, `packages/backend/src/index.ts`, `packages/backend/src/config.ts` (`providerUpdateLockFile`, `providerUpdateLogsDir`, both in `BASE_DIR`)

**Consumes:** 1.3's checker, 2.1's lock, 2.2's runner.

**Produces:**

```ts
interface ProviderUpdateService {
    start(): void; // first check after 10 s, then every 6 h
    list(options?: { recheck?: boolean }): Promise<ProviderUpdatesResponse>;
    update(payload: ProviderUpdatePayload): Promise<ProviderUpdateResult>;
    onVersionChanged(listener: (type: AgentType, version: string) => void): () => void; // used by Section 5
    dispose(): void; // timers only; never the installer
}
// session-lifecycle
countLiveSessionsByAgent(): Promise<Partial<Record<AgentType, number>>>;
```

- `countLiveSessionsByAgent`: refs of tasks, projects and master whose id `getLiveOrStartingOwner` knows, grouped by `type`. CLI and SDK, idle included.
- `list` answers at once with what is known. `recheck` starts a check in the background when the last one is over 10 minutes old; its result arrives as a broadcast.
- `update`: `not-available` unless the row is `available` and has no `waiting` or `updating` run. If live sessions are more than `confirmedSessions`, answer `sessions-changed` with the new count. Otherwise queue it and answer `{ ok: true }`.
- The queue runs one at a time. While another backend holds the lock, the entry stays `waiting` and tries again every 2 seconds.
- When its turn comes: `updating`; run; `redetect`; higher version gives `updated`. Otherwise `failed`, with `Still on <version>. <output>` for exit code 0 and the output for the rest, or `The update command failed with no output.` The lock is released on every path.
- `holder()` belonging to another process shows that agent as `updating` here too, polled every 2 seconds while held; when it ends, `redetect` and drop the state. This covers a restarted backend and a second one.
- `updated` and `failed` stay for 10 minutes, or until the next `update` of that agent.
- Broadcast `PROVIDER_UPDATES_LIST` when the list really changed. On `onAgentsChanged`, broadcast `AGENTS_LIST` with `{ agents }`.
- Register the handlers next to `registerDevServerHandlers`, validating the payload: known agent type, `confirmedSessions` a whole number of at least 0. Call `start()` after `server.start()`, `dispose()` in `shutdown`.

- [ ] **Step 1: Failing tests** with fake checker, lock, runner and clock: an update that raises the version; exit 0 with the same version gives `Still on 0.29.2.` and never `updated`; two updates run in order; a runner that throws releases the lock; 1 confirmed and 2 live refuses, 2 confirmed and 1 live runs; `blocked` is refused; a lock already held by a live installer shows `updating` and nothing is spawned; a mobile client calling either message is refused by the existing policy.
- [ ] **Step 2:** Implement; tests pass.
- [ ] **Step 3:** Run `packages/backend` tests for the touched areas in parallel groups, `bun run typecheck`, lint. Commit `feat(updates): update agent CLIs from the backend`. Update the handoff.
