# Section 5: Desktop main process

## Task 5.1: The wait controller

**Files:** Create `electron/src/restart-wait.ts`, `electron/src/restart-wait.test.ts`. Modify `electron/src/update-controller.ts` and its test, `packages/shared/src/types/restart.ts`.

**Produces:**

```ts
// shared
type RestartReason = "update" | "restart";
interface UnsavedWork { id: string; label: string }
interface UnsavedReport { revision: number; items: UnsavedWork[] } // revision grows with every edit
interface RestartView {
    phase: "idle" | "waiting" | "committing" | "restarting";
    reason: RestartReason | null;
    status: RestartWaitStatus | null;
    unsaved: UnsavedReport;
    confirmUnsaved: boolean; // unsaved work changed since the owner confirmed
    backendUnreachable: boolean;
    error: string | null; // the resume list couldn't be saved
}

// electron
interface RestartWait {
    getView(): RestartView;
    begin(reason: RestartReason): Promise<void>;
    cancel(): Promise<void>;
    force(opts: { confirmedRevision: number | null; withoutList: boolean }): Promise<void>;
    setUnsaved(report: UnsavedReport): void; // no items when the window closes
    installFailed(): void;
    quitting(): void; // the owner quits
}
function createRestartWait(deps: {
    fetchBackend(path: string, init?: RequestInit): Promise<Response>;
    /** Covers the window, saves its bounds and drafts, returns the final unsaved work. Null: no answer in 5 s. */
    freezeWindow(): Promise<UnsavedReport | null>; // no window: an empty report
    releaseWindow(): void;
    waitForBackendExit(waitId: string): Promise<void>; // kills it when the limits are over
    backendExited(): boolean;
    canInstall(): boolean;
    install(): boolean;
    relaunch(opts?: { installFailed: boolean }): void;
    publish(view: RestartView): void;
    lastKeyPressAt(): number;
    now(): number;
    schedule(run: () => void, ms: number): () => void;
}): RestartWait;
```

`UpdateController.install()` returns whether it started, `canInstall()` tells whether it could, and a new dependency `onInstallFailed()` is called from the install branch of `fail`. `stopBackendProcessGracefully` takes an optional `waitId`, sent as the body of its shutdown requests; `waitForBackendExit` is that call.

**Waiting.** `begin` makes a new `waitId`, sends `wait` and polls the status every second, each request limited to 2 s. A second `begin` while waiting does nothing. It is ready when there are no blockers, no unsaved work, and 10 s have passed since the last key press. The key-press rule is skipped if the first status had no blockers and there was no unsaved work. Three failed polls in a row set `backendUnreachable`; one good poll clears it.

**Committing**, when ready or on `force`:
1. For an update, `canInstall()` false → cancel.
2. Phase `committing`, `freezeWindow()`. From here nothing can be typed, so the answer is final. Unsaved work without `force`, or no answer → release and keep waiting. With `force`, unsaved work whose revision isn't `confirmedRevision` → release, set `confirmUnsaved`; no answer → go on.
3. Send `commit`, limited to 10 s, with `force` 15 s.
   - `not-ready` → release, keep waiting, and don't commit again for 5 s.
   - `save-failed` → release, set `error`, stop trying automatically. The owner may `force` again or with `withoutList`.
   - No answer: the process has exited → go on. Otherwise without force → release and keep waiting; the next `commit` has the same id. With force → go on.
   - `committed` → go on.
4. Phase `restarting`. `waitForBackendExit(waitId)`, then `install()` or `relaunch()`.

The backend is gone once this phase ends, so a failed install can't return to waiting. If `install()` returns false or throws, `installFailed` is called, or the app still runs 30 s after `install()`: `relaunch({ installFailed: true })`. The app opens again in the old version, resumes the chats and says so.

**Cancelling.** `cancel` in `waiting` or `committing` sends `cancel`. Answer `cancelled` → idle. Answer `committed` → the restart goes on. No answer → idle, and the request is repeated every second until the backend confirms; a new wait can't start before that. If the backend process exits after a `commit` was sent, the restart goes on, whatever the phase. In `restarting`, `cancel` does nothing.

**Quitting.** `before-quit` calls `quitting()`. Before the backend has exited, this ends the wait, and the normal quit follows: its shutdown request has no `waitId`, so no list is left. After that, the quit is the restart's own and is ignored.

- [ ] **Step 1: Failing tests** with a fake clock and fake backend, one per sentence above. Also:
  - unsaved work appearing after the last chat finished holds the restart; so does unsaved work first reported by `freezeWindow`.
  - `force` confirmed at revision 3, `freezeWindow` answers revision 4 → no `commit` sent, `confirmUnsaved` set.
  - the backend exits without its `committed` reply arriving → install runs once.
  - `cancel` crossing with `committed` → install runs. `cancel` with the backend down, then back → repeated until confirmed.
  - Quit while `commit` is pending → no install, no relaunch.
  - an unreachable backend plus `force` still installs, after `waitForBackendExit`.
- [ ] **Step 2:** Implement, tests pass. **Step 3:** Commit `feat(electron): wait for chats before updating`.

## Task 5.2: Menu and IPC

**Files:** Modify `electron/src/main.ts`, `app-menu.ts`, `auto-updater.ts`, `ipc-handlers.ts`, `preload.ts`, `window-manager.ts`, `packages/ui/src/env.d.ts`.

- IPC: `get-restart-view`, `restart-view` (event), `begin-restart`, `cancel-restart`, `force-restart`, `set-unsaved-work`, `freeze-window` (request to the window, answered with an `UnsavedReport`), `release-window`. `quit-and-install-update` becomes `begin("update")`. Preload names: `getRestartView`, `onRestartView`, `beginRestart(reason)`, `cancelRestart`, `forceRestart(opts)`, `setUnsavedWork(report)`, `onFreezeWindow(handler)`, `onReleaseWindow(handler)`.
- Menu: "Restart to Update to v…" and "Retry Update Installation" call `begin("update")`. New item `Restart Taskflow…` below it asks `Restart Taskflow? Chats finish their current turn first, then resume by themselves.` with Restart and Cancel, then `begin("restart")`. It is hidden while an update is ready, because updating restarts too. While waiting, both items are replaced by `Waiting to Restart…`, which shows the window and opens the dialog.
- `relaunch()` sets `exitConfirmed`, then `app.relaunch()` and `app.quit()`, as the data folder change does today; share that code. After a failed install it adds the argument `--update-install-failed`; the next start shows `The update couldn't be installed. Taskflow is running the previous version and will offer the update again.` and doesn't pass the argument on.
- The backend exits before the app does. Its exit must not show an error or a reconnect message during `committing` and `restarting`, and the quit cleanup must work without it.
- Key presses: `before-input-event` on the main window. Clear unsaved work when the window closes.
- [ ] **Step 1:** Implement. **Step 2:** `bun run typecheck`, and the Electron tests pass.
- [ ] **Step 3:** In a dev app on a sandbox: Restart Taskflow with no chats relaunches at once; with one running chat it waits and then relaunches; an ordinary Quit during the wait quits and leaves no resume list; an `install()` made to fail reopens the app with its chats and the message.
- [ ] **Step 4:** Commit `feat(electron): restart menu item and wait controls`.
