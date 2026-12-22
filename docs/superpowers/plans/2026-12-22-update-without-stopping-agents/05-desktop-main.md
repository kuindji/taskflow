# Section 5: Desktop main process

## Task 5.1: The wait controller

**Files:** Create `electron/src/restart-wait.ts`, `electron/src/restart-wait.test.ts`. Modify `electron/src/backend-shutdown.ts` and its test, `electron/src/backend-manager.ts`, `electron/src/update-controller.ts` and its test, `packages/shared/src/types/restart.ts`.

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
    error: { kind: "save-failed" | "still-running"; message: string } | null;
}

// electron
interface RestartWait {
    getView(): RestartView;
    begin(reason: RestartReason): Promise<void>;
    cancel(): Promise<void>;
    force(opts: { confirmedRevision: number | null; withoutList: boolean }): Promise<void>;
    setUnsaved(report: UnsavedReport): void; // no items when the window closes
    installFailed(): void;
    /** Asked by `before-quit`. True: quit as usual. False: the restart has won and quits by itself. */
    allowQuit(): Promise<boolean>;
}
function createRestartWait(deps: {
    fetchBackend(path: string, init?: RequestInit): Promise<Response>;
    /** Covers the window, saves its bounds and drafts, returns the final unsaved work. Null: no answer in 5 s. */
    freezeWindow(): Promise<UnsavedReport | null>; // no window: an empty report
    releaseWindow(): void;
    stopBackend(): Promise<boolean>; // true only once the process has really exited
    backendExited(): boolean;
    canInstall(): boolean;
    install(): boolean;
    relaunch(opts?: { installFailed: boolean }): void;
    /** Native dialog, used when the window doesn't answer. */
    confirmUnresponsive(): Promise<boolean>;
    publish(view: RestartView): void;
    lastKeyPressAt(): number;
    now(): number;
    schedule(run: () => void, ms: number): () => void;
}): RestartWait;
```

`UpdateController.install()` returns whether it started, `canInstall()` tells whether it could, and a new dependency `onInstallFailed()` is called from the install branch of `fail`. `stopBackend` is `stopBackendGracefully` with one change: after its kill signal, `stopBackendProcessGracefully` waits up to 5 s for the `exit` event and returns whether it came, and the process handle is kept until then. Today it returns right after the signal, and the old backend could still be alive when the new app starts.

**Waiting.** `begin` makes a new `waitId`, sends `wait` and polls the status every second, each request limited to 2 s. A second `begin` while waiting does nothing. It is ready when there are no blockers, no unsaved work, and 10 s have passed since the last key press. The key-press rule is skipped if the first status had no blockers and there was no unsaved work. Three failed polls in a row set `backendUnreachable`; one good poll clears it.

**Committing**, when ready or on `force`:
1. For an update, `canInstall()` false → cancel.
2. Phase `committing`, `freezeWindow()`. From here nothing can be typed, so the answer is final. Without `force`, unsaved work or no answer → release and keep waiting. With `force`, unsaved work whose revision isn't `confirmedRevision` → release and set `confirmUnsaved`; no answer → `confirmUnresponsive()` (`The Taskflow window isn't responding. Unsaved changes may be lost.` with `Restart anyway` and `Cancel`).
3. Send `commit`, limited to 10 s, with `force` 15 s.
   - `not-ready` → release, keep waiting, and don't commit again for 5 s.
   - `save-failed` → release, set `error`, stop trying automatically. The owner may `force` again or with `withoutList`.
   - `committed`, or the process has exited → go on.
   - No answer, process alive: the backend may still commit, so **the cover stays**. With force → go on. Otherwise send the same `commit` again (it gets the answer of the one in progress) and set `backendUnreachable`; the cover then offers `Restart now` (force) and `Cancel`.
4. Phase `restarting`. `stopBackend()`, then `install()` or `relaunch()`. If it returns false, nothing is started: set `error` to `still-running`, and the cover offers `Try again`, which repeats this step.

The backend is gone once this phase ends, so a failed install can't return to waiting. If `install()` returns false or throws, `installFailed` is called, or the app still runs 30 s after `install()`: `relaunch({ installFailed: true })`. The app opens again in the old version, resumes the chats and says so.

**Cancelling.** In `waiting`, `cancel` goes idle at once and repeats its request every second until the backend confirms it; a new wait can't start before that. In `committing`, the cover stays until there is an answer: `cancelled` → release and idle; `committed`, or the process exits → the restart goes on. In `restarting`, `cancel` does nothing.

**Quitting.** In `idle` and `waiting`, `allowQuit()` ends the wait and answers true: an ordinary quit. In `committing` it does what `cancel` does: `cancelled` → true; `committed` or exited → false, and the restart finishes; no answer within 5 s → true: the app quits and never installs or relaunches, even if the commit still wins. The list then stays, and the chats resume at the next start. In `restarting` it answers false until the restart's own quit, then true. The quit cleanup, including saving the window bounds, starts only after `allowQuit()` answered true.

- [ ] **Step 1: Failing tests** with a fake clock and fake backend, one per sentence above. Also:
  - Quit with `cancel` unanswered for 5 s, and the backend commits afterwards → no install, no relaunch.
  - unsaved work appearing after the last chat finished holds the restart; so does unsaved work first reported by `freezeWindow`.
  - `force` confirmed at revision 3, `freezeWindow` answers revision 4 → no `commit` sent, `confirmUnsaved` set.
  - the backend exits without its `committed` reply arriving → install runs once.
  - `commit` times out and the backend commits later → the window was never released in between.
  - `cancel` crossing with `committed` → install runs. `cancel` while waiting with the backend down, then back → repeated until confirmed.
  - Quit while `commit` is pending: answered `cancelled` → quits, no install; the backend exits first → install runs once and the app doesn't just quit.
  - an unreachable backend plus `force` still installs, but only after the `exit` event. A kill whose exit comes 2 s later → install waits for it; one whose exit never comes → no install, `still-running`.
  - no answer from the window plus `force` → the native question; Cancel sends no `commit`.
- [ ] **Step 2:** Implement, tests pass. **Step 3:** Commit `feat(electron): wait for chats before updating`.

## Task 5.2: Menu and IPC

**Files:** Modify `electron/src/main.ts`, `app-menu.ts`, `auto-updater.ts`, `ipc-handlers.ts`, `preload.ts`, `window-manager.ts`, `packages/ui/src/env.d.ts`.

- IPC: `get-restart-view`, `restart-view` (event), `begin-restart`, `cancel-restart`, `force-restart`, `set-unsaved-work`, `freeze-window` (request to the window, answered with an `UnsavedReport`), `release-window`. `quit-and-install-update` becomes `begin("update")`. Preload names: `getRestartView`, `onRestartView`, `beginRestart(reason)`, `cancelRestart`, `forceRestart(opts)`, `setUnsavedWork(report)`, `onFreezeWindow(handler)`, `onReleaseWindow(handler)`.
- Menu: "Restart to Update to v…" and "Retry Update Installation" call `begin("update")`. New item `Restart Taskflow…` below it asks `Restart Taskflow? Chats finish their current turn first, then resume by themselves.` with Restart and Cancel, then `begin("restart")`. It is hidden while an update is ready, because updating restarts too. While waiting, both items are replaced by `Waiting to Restart…`, which shows the window and opens the dialog.
- `relaunch()` sets `exitConfirmed`, then `app.relaunch()` and `app.quit()`, as the data folder change does today; share that code. (Its drafts are saved before the change is sent, see 6.3.) After a failed install it adds the argument `--update-install-failed`; the next start shows `The update couldn't be installed. Taskflow is running the previous version and will offer the update again.` and doesn't pass the argument on.
- The backend exits before the app does. Its exit must not show an error or a reconnect message during `committing` and `restarting`, and the quit cleanup must work without it.
- Key presses: `before-input-event` on the main window. Clear unsaved work when the window closes.
- [ ] **Step 1:** Implement. **Step 2:** `bun run typecheck`, and the Electron tests pass.
- [ ] **Step 3:** In a dev app on a sandbox: Restart Taskflow with no chats relaunches at once; with one running chat it waits and then relaunches; an ordinary Quit during the wait quits and leaves no resume list; an `install()` made to fail reopens the app with its chats and the message.
- [ ] **Step 4:** Commit `feat(electron): restart menu item and wait controls`.
