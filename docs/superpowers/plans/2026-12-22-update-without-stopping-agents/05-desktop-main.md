# Section 5: Desktop main process

## Task 5.1: The wait controller

**Files:** Create `electron/src/restart-wait.ts`, `electron/src/restart-wait.test.ts`. Modify `electron/src/update-controller.ts` and its test, `packages/shared/src/types/restart.ts`.

**Produces:**

```ts
// shared
type RestartReason = "update" | "restart";
interface UnsavedWork { id: string; label: string }
interface RestartView {
    phase: "idle" | "waiting" | "restarting";
    reason: RestartReason | null;
    status: RestartWaitStatus | null;
    unsaved: UnsavedWork[];
    backendUnreachable: boolean;
    error: string | null; // the resume list couldn't be saved
}

// electron
interface RestartWait {
    getView(): RestartView;
    begin(reason: RestartReason): Promise<void>;
    cancel(): Promise<void>;
    force(): Promise<void>;
    setUnsaved(items: UnsavedWork[]): void; // [] when the window closes
    installFailed(): Promise<void>;
}
function createRestartWait(deps: {
    fetchBackend(path: string, init?: RequestInit): Promise<Response>;
    install(): boolean;
    relaunch(): void;
    publish(view: RestartView): void;
    lastKeyPressAt(): number;
    now(): number;
    schedule(run: () => void, ms: number): () => void;
}): RestartWait;
```

`UpdateController.install()` returns whether it started, and gets a dependency `onInstallFailed()` called from the install branch of `fail`.

Behaviour: `begin` sends `wait` and polls the status every second, each request limited to 2 s. It is ready when there are no blockers, no unsaved work, and 10 s have passed since the last key press. The key-press rule is skipped if the first status had no blockers and there was no unsaved work. When ready, send `commit`; `not-ready` means keep waiting. `save-failed` stops the automatic restart, sets `error`, and leaves the choice to the owner. After a commit, check unsaved work and the last key press again, because they can change while the backend finishes requests. If they no longer allow a restart, send `wait` with the same id, which undoes the commit, and keep waiting. Otherwise the phase is `restarting`, then `install()` or `relaunch()`. If `install()` returns false or `installFailed` is called, cancel. Three failed polls in a row set `backendUnreachable`; one good poll clears it. `force` sends `commit` with `force: true`, limited to 15 s. If the backend answers `save-failed`, show `error`; a second `force` goes on without a list. If it doesn't answer at all, go on.

Each `begin` makes a new `waitId`, sent with every action. `cancel` goes to `idle` at once and repeats the request every second until the backend confirms it, also while a new wait can't start yet. Answers for an old id are ignored.
 A second `begin` while waiting does nothing.

- [ ] **Step 1: Failing tests** with a fake clock and fake backend, one per sentence above. Also: `cancel` during `restarting` does nothing; unsaved work appearing after the last chat finished holds the restart; an unreachable backend plus `force` still installs. Typing, or a file becoming unsaved, while the `commit` answer is pending → no install, `wait` sent again. `cancel` with the backend down, then back → it is repeated until confirmed, and a late `committed` answer installs nothing.
- [ ] **Step 2:** Implement, tests pass. **Step 3:** Commit `feat(electron): wait for chats before updating`.

## Task 5.2: Menu and IPC

**Files:** Modify `electron/src/main.ts`, `app-menu.ts`, `auto-updater.ts`, `ipc-handlers.ts`, `preload.ts`, `window-manager.ts`, `packages/ui/src/env.d.ts`.

- IPC: `get-restart-view`, `restart-view` (event), `begin-restart`, `cancel-restart`, `force-restart`, `set-unsaved-work`. `quit-and-install-update` becomes `begin("update")`. Preload names: `getRestartView`, `onRestartView`, `beginRestart(reason)`, `cancelRestart`, `forceRestart`, `setUnsavedWork(items)`.
- Menu: "Restart to Update to v…" and "Retry Update Installation" call `begin("update")`. New item `Restart Taskflow…` below it asks `Restart Taskflow? Chats finish their current turn first, then resume by themselves.` with Restart and Cancel, then `begin("restart")`. It is hidden while an update is ready, because updating restarts too. While waiting, both items are replaced by `Waiting to Restart…`, which shows the window and opens the dialog.
- `relaunch()` sets `exitConfirmed`, then `app.relaunch()` and `app.quit()`, as the data folder change does today; share that code.
- Key presses: `before-input-event` on the main window. Clear unsaved work when the window closes.
- [ ] **Step 1:** Implement. **Step 2:** `bun run typecheck`, and the Electron tests pass.
- [ ] **Step 3:** In a dev app on a sandbox: Restart Taskflow with no chats relaunches at once; with one running chat it waits and then relaunches; an ordinary Quit during the wait quits and leaves no resume list.
- [ ] **Step 4:** Commit `feat(electron): restart menu item and wait controls`.
