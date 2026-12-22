# Section 4: Chats come back

## Task 4.1: The resumer

**Files:** Create `packages/backend/src/services/restart-resumer.ts` and its test. Modify `index.ts`, `handlers/session.ts`, `api/routes/session-routes.ts`.

**Consumes:** `RestartResumeFile`, `resumeSession`, `restoreStartedBy`, `continueAfterRestart`.

**Produces:**

```ts
interface RestartResumer {
    load(): Promise<void>;  // awaited before the server listens
    start(): Promise<void>; // settles when every listed chat was tried
    /** Resumes a listed, waiting chat right away; null when it isn't one. */
    resumeNow(sessionId: string, cols?: number, rows?: number, ctx?: ClientContext): Promise<string> | null;
    pause(): Promise<void>; // effective at once; settles when every running try has stopped at a step or finished
    unpause(): void;        // goes on where it stopped
    unfinishedEntries(): StoredResumeEntry[]; // synchronous: "waiting" or "failed"
}
const RESTART_RESUME_CONCURRENCY = /* from Section 1 */;
```

`load()` runs before the server listens, so a Resume that arrives early already sees the list. `start()` runs after the server listens and flows are recovered; startup doesn't wait for it.

Order: cut-off, then `queued`, then the rest; chats with `heldChats` in a second pass. For each chat:
1. Save `state: "tried"`. If that save fails, stop and report the remaining chats as not resumed: trying anyway could repeat them after a crash.
2. Skip it silently if its session is gone or no longer `interrupted`.
3. `resumeSession`, then `restoreStartedBy`.
4. `continueAfterRestart` with `releaseQueue: !queueHeld`, `unread` and `mayHandOff: () => !paused`. The hand-off is the moment `mayHandOff` returns true. On `paused`, wait for `unpause()` and call it again.
5. Remove its entry. On a failure in 3 or 4, save `state: "failed"` instead. An `unconfirmed` chat that resumed also becomes `failed`, with `resumed: true`: it is only waiting to be reported.

Entries found as `tried` at boot belong to a run that crashed midway. They become `failed` and aren't tried again.

**A second planned restart.** While paused, no try goes from one step to the next, and none makes its hand-off. `unfinishedEntries()` returns every entry whose hand-off hasn't been made as `waiting`, plus the ones not reported yet as `failed`. A chat whose hand-off was made is an ordinary live chat by then.

`message` is the continue text when `cutOff`, otherwise null. Chats with `heldChats` get their message after the second pass's resumes: `Taskflow has restarted. The chats you started are running now: <labels>.`, plus ` These didn't start: <labels>.` when some failed. When also cut off, it follows the continue text after a blank line. A held chat counts as running only if its first message was released; one whose queue stayed on hold is listed under ` Waiting for the owner: <labels>.` Held chats that were closed meanwhile are left out; if none are left, that part is dropped.

**Reporting.** When every chat was tried, one notification covers the `failed` ones. Those with `resumed` go into the second part: `Couldn't resume 2 chats after the restart: Fix login, Review PR.` and ` Check whether the last message arrived in: API tests.`, each part only when it applies. It is on the first such chat's project, task and session. Its ID is `restart-<list id>`; `NotificationStore.create` takes an optional ID and returns the existing one if it is there. Only after it is saved is the file removed. So a crash before that reports again at the next start, and a crash after it can't report twice. If it can't be saved, the file stays. Saving and broadcasting `NOTIFICATION_CREATED` go through one helper shared with `notification-routes.ts`. Check that a notification for a Master chat (no project) shows in the popover, and fix that if it doesn't.

`SESSION_RESUME` and `POST /api/sessions/:id/resume` try `resumeNow` first. Mobile callers go through the same mobile checks as `resumeSession`.

- [ ] **Step 1: Failing tests** with a fake lifecycle and manager:
  - order and concurrency limit; a parent's message comes after its held chat has resumed.
  - the entry is `tried` in the file before `resumeSession` is called, and gone once all steps are done.
  - a second resumer on the same file after a "crash" right after the mark: that chat isn't tried and is named in the notification; the waiting ones resume.
  - a crash after one failure and before the rest finished: the next start names the failed chat, exactly once, also after another crash between saving the notification and removing the file.
  - a second planned restart with one try paused in `resumeSession`, one paused right before the hand-off, one just handed off and one waiting: the first two and the last are carried over as they were; the third isn't. The same, then undone: every chat gets its message exactly once.
  - an unconfirmed chat that resumed, then a crash before the batch finished → the next start still asks to check it, once, and doesn't resume it from the list again.
  - `cutOff` → exactly one message; `queueHeld` → `releaseQueue: false`.
  - one failure → the others resume, and a connected client gets exactly one `NOTIFICATION_CREATED` naming it. Also when the only failed chat is a Master chat.
  - closed chat → skipped, no notification.
  - `resumeNow` on a waiting chat applies the same message and queue rules, and `start` doesn't try it again. A Resume request sent the moment the server listens, before `start()`, does the same.
- [ ] **Step 2:** Implement, wire, tests pass.
- [ ] **Step 3: Real check** in the sandbox with three Claude chats: one idle with a queued message, one in a turn, one never used with a held first prompt. Commit with `force`; the backend exits by itself; start it again. All three come back; the second continues by itself.
- [ ] **Step 4:** Commit `feat(backend): resume chats after a restart`.
