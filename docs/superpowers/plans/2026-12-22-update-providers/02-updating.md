# Section 2: Updating

## Task 2.1: The machine-wide lock

**Files:**
- Create: `packages/backend/src/services/provider-updates/update-lock.ts`, `__tests__/update-lock.test.ts`

**Produces:**

```ts
interface UpdateLockRecord { id: string; type: AgentType; pid: number; startedSec: number | null }
interface UpdateLock {
    /** null: someone else holds it. */
    acquire(type: AgentType): Promise<{ setInstaller(pid: number): Promise<void>; release(): Promise<void> } | null>;
    /** The live holder, or null. Removes a stale file. */
    holder(): Promise<UpdateLockRecord | null>;
}
function createUpdateLock(file: string, deps?: { startTime?: (pid: number) => Promise<number | null>; pid?: number }): UpdateLock;
```

- File: `<baseDir>/provider-update.lock`. Write the whole record to a temporary file beside it and publish that with `link()`, which fails when the lock exists (as `readOrCreateSecret` in `config.ts` does), so nobody ever sees a lock without its owner. It holds the backend's own process until `setInstaller` replaces it (write-then-rename) with the installer's.
- `id` is a UUID per acquisition; `setInstaller` and `release` act only on their own id.
- Stale when the process is gone (`kill(pid, 0)` gives `ESRCH`) or its start time, from `createPosixProcessOps().startTime`, differs from `startedSec`, so a reused process id does not block updates for good. Compare start times only when both are known: a live process whose start time is unknown now, or was when it was recorded, counts as the holder. A file that does not parse is stale.
- `startTime` throws for a live process it cannot read, so treat a throw as unknown.
- `setInstaller`, `release` and removing a stale file each run inside `acquireFileMutationLock(file)`: read the record again, check it, then change it. Stale removal compares the whole record, since `setInstaller` changes the process but keeps the id. Without this, a late unlink could delete the next holder's lock. A `release` that cannot get that lock is logged; the record then goes stale by itself.

- [ ] **Step 1: Failing tests:** a second `acquire` gets null; a dead process and a reused id are both stale; after `setInstaller`, a new lock object (a restarted backend) sees the installer as holder; `release` leaves someone else's record alone; a live holder recorded with `startedSec: null` stays the holder; two acquires racing over a stale file give exactly one winner; a stale removal paused before its unlink, while the owner releases and a third backend acquires, leaves the third one's lock in place.
- [ ] **Step 2:** Implement; tests pass; commit `feat(updates): lock for one update per machine`.

## Task 2.2: The runner

**Files:**
- Create: `packages/backend/src/services/provider-updates/update-runner.ts`, `__tests__/update-runner.test.ts`

**Produces:**

```ts
function runUpdateCommand(
    command: ProviderCommand,
    /** `beforeRun` resolving false: nothing runs and the result is null. */
    options: { logFile: string; beforeRun: (pid: number) => Promise<boolean> },
): Promise<{ exitCode: number | null; output: string } | null>;
```

- **No gap between starting and locking.** Spawn `/bin/sh -c 'read -r go && [ "$go" = go ] || exit 125; exec "$@" </dev/null' sh <argv…>`. The shell waits; `beforeRun(pid)` records it with `setInstaller`; only when it gives true, write `go\n` in the same turn, with no `await` between. False closes stdin instead. `exec` keeps the process id. If the backend dies or `beforeRun` throws before that, the shell reads end-of-file and exits without running anything.
- `child_process.spawn` with `detached: true`, `unref()`, stdin as a pipe for `go` only, and stdout and stderr both going to `logFile` as a file descriptor. Pipes would break the installer when the backend exits.
- Environment: `process.env` without `CLAUDECODE`, `CLAUDE_CODE_ENTRYPOINT` and `TASKFLOW_*`, plus `PATH: buildShellPath()`, `NO_COLOR=1`, then the command's `env`, minus its `unsetEnv`. Working directory: the home folder.
- `output`: the last 4 KB, without ANSI sequences or carriage-return redraws, repeated spinner lines collapsed, at most the last 6 non-empty lines.
- `exitCode: null` with the message only when `/bin/sh` itself cannot start. A missing or non-executable CLI is the shell's own non-zero code and message.

- [ ] **Step 1: Failing tests** with small shell scripts: output and code are returned; a script that reads stdin ends; OpenCode-style spinner output becomes one line; a missing executable gives a non-zero code and a message; a script started from a child Bun process that then exits still writes its marker file; when that process is killed before sending `go`, the script never runs; nor when `beforeRun` gives false; `unsetEnv` removes an inherited variable; arguments with spaces and quotes arrive intact.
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
    /** The checker's `onChecked`. Used by Section 5. */
    onChecked(listener: (versions: Partial<Record<AgentType, string>>) => void): () => void;
    /** A session reported the version it runs. Refreshes that agent when it differs from the known one. */
    reportVersion(type: AgentType, version: string): void;
    dispose(): void; // timers only; never the installer
}
// session-lifecycle
countLiveSessionsByAgent(): Partial<Record<AgentType, number>>;
```

- `countLiveSessionsByAgent`: record the agent type by session id where `startingOwners.set` is called (new launches and resumes). Count the recorded ids that are in `startingOwners` or `owners`, or that `ptyManager.has` or `sdkSessionManager.has`, and forget the others while counting. `owners` alone is not enough: a scheduled session (`internal: true`) leaves `startingOwners` once started and never enters `owners`. Do not count from stored refs either: scheduled sessions never get one, and new launches get theirs late.
- **One 2-second tick**, from `start()` until `dispose()`, does all the watching: it reads `holder()` and `countLiveSessionsByAgent()`, retries a waiting update, and broadcasts when the list changed. The first tick runs at once in `start()`, before the first check. Ticks don't overlap and never wait for an installer or a check. An idle tick is one failed file read and a count in memory; it starts no process.
- `list` answers at once with what is known. `recheck` starts a check in the background when the last one is over 10 minutes old; its result arrives as a broadcast.
- `update`: `not-available` unless the row is `available` and has no `waiting` or `updating` run. If live sessions are more than `confirmedSessions`, answer `sessions-changed` with the new count. Otherwise queue it and answer `{ ok: true }`.
- The queue runs one at a time. While another backend holds the lock, the entry stays `waiting` and tries again on the next tick.
- When its turn comes and it holds the lock: `refresh` the agent and use only the row and command it returns. `version` null: `failed` with `Could not read the installed version.`, nothing runs. No longer `available`: drop the run. More live sessions than confirmed: set `confirm`, start nothing. Otherwise `updating` and run. `beforeRun` awaits `setInstaller`, then counts sessions once more and gives false when there are more than confirmed: `confirm` again. After the run, `refresh`; a `version` higher than the one `refresh` gave before the run is `updated`. Otherwise `failed`, with `Still on <version>. <output>` for exit code 0, `Could not read the version after updating. <output>` when it is null, and the output for the rest, or `The update command failed with no output.` The lock is released on every path.
- A lock held by another process shows that agent as `updating` here too. When a tick finds it gone, or finds another `id` in it, that update has ended: `refresh` its agent and drop the state, unless the new holder updates the same agent. This covers a restarted backend and a second one.
- `isUpdating` is true for the agent of an observed foreign lock, and for our own from before the first `refresh` until the last one is done. `reportVersion` does nothing for it.
- An agent with a run keeps its row even when the CLI is not detected, so a failure stays visible: the last known row, or `installed: ""`, `latest: null` and `unknown` when there is none.
- `updated`, `failed` and `confirm` stay for 10 minutes, or until the next `update` of that agent.
- Broadcast `PROVIDER_UPDATES_LIST` when the list really changed. On `onAgentsChanged`, broadcast `AGENTS_LIST` with `{ agents }`.
- Register the handlers next to `registerDevServerHandlers`, validating the payload: known agent type, `confirmedSessions` a whole number of at least 0. Call `start()` after `server.start()`, `dispose()` in `shutdown`.

- [ ] **Step 1: Failing tests** with fake checker, lock, runner and clock: an update that raises the version; exit 0 with the same version gives `Still on 0.29.2.` and never `updated`; two updates run in order; a runner that throws releases the lock; 1 confirmed and 2 live refuses, 2 confirmed and 1 live runs; a session that starts while the update waits gives `confirm` and no spawn; another backend finishing the same update meanwhile drops the run without a spawn; `blocked` is refused; a lock already held by a live installer shows `updating` at once after `start()`, also for a CLI that is not detected, and nothing is spawned; a lock another backend takes later shows on the next tick; a foreign lock that goes from Kimi to Claude between two ticks refreshes Kimi; a session starting during `setInstaller` gives `confirm` and nothing runs; an unreadable version before the run fails without running; an installer that leaves no CLI behind keeps a `failed` row; a session starting or ending broadcasts the new count; `reportVersion` with the known version does not probe; a mobile client calling either message is refused by the existing policy.
  In the session-lifecycle tests: the count for CLI, SDK, starting, resumed, master and scheduled (`internal`) sessions, the scheduled one still counted after its launch has finished, and zero after each ends.
- [ ] **Step 2:** Implement; tests pass.
- [ ] **Step 3:** Run `packages/backend` tests for the touched areas in parallel groups, `bun run typecheck`, lint. Commit `feat(updates): update agent CLIs from the backend`. Update the handoff.
