# Section 4: Chats come back

## Task 4.1: The resumer

**Files:** Create `packages/backend/src/services/restart-resumer.ts` and its test. Modify `index.ts`, `handlers/session.ts`, `api/routes/session-routes.ts`.

**Consumes:** `RestartResumeFile`, `resumeSession`, `restoreStartedBy`, `continueAfterRestart`.

**Produces:**

```ts
interface RestartResumer {
    start(): Promise<void>; // settles when every listed chat was tried
    /** Resumes a listed, untried chat right away; null when it isn't one. */
    resumeNow(sessionId: string, cols?: number, rows?: number, ctx?: ClientContext): Promise<string> | null;
    pause(): void;    // takes no new chats; tries already running go on
    unpause(): void;  // the commit was undone
    unfinishedEntries(): RestartResumeEntry[]; // untried, plus tried ones whose steps aren't all done
}
const RESTART_RESUME_CONCURRENCY = /* from Section 1 */;
```

Order: cut-off, then `queued`, then the rest; chats with `heldChats` in a second pass. For each chat:
1. Set `tried: true` in the file. If that save fails, stop and report the remaining chats as not resumed: trying anyway could repeat them after a crash.
2. Skip it silently if its session is gone or no longer `interrupted`.
3. `resumeSession`, `restoreStartedBy`, then `continueAfterRestart` with `releaseQueue: !queueHeld` and `unread`.
4. Remove its entry, also after a failure or a skip.

Entries that are already `tried` when the backend starts belong to a run that crashed midway. They aren't tried again; they count as failures, so the owner is told. A second planned restart is different: `unfinishedEntries()` are written back with `tried: false`, unless their continue message was already handed to the agent.

`message` is the continue text when `cutOff`, otherwise null. Chats with `heldChats` get their message after the second pass's resumes: `Taskflow has restarted. The chats you started are running now: <labels>.`, plus ` These didn't start: <labels>.` when some failed. When also cut off, it follows the continue text after a blank line. A held chat counts as running only if its first message was released; one whose queue stayed on hold is listed under ` Waiting for the owner: <labels>.` Held chats that were closed meanwhile are left out; if none are left, that part is dropped.

Failures: one notification, saved and broadcast as `NOTIFICATION_CREATED` through one helper shared with `notification-routes.ts`, on the first failed chat's project, task and session: `Couldn't resume 2 chats after the restart: Fix login, Review PR`. Check that a notification for a Master chat (no project) shows in the popover, and fix that if it doesn't.

`SESSION_RESUME` and `POST /api/sessions/:id/resume` try `resumeNow` first. Mobile callers go through the same mobile checks as `resumeSession`.

`start()` runs after the server listens and flows are recovered. Startup doesn't wait for it.

- [ ] **Step 1: Failing tests** with a fake lifecycle and manager:
  - order and concurrency limit; a parent's message comes after its held chat has resumed.
  - the entry is `tried` in the file before `resumeSession` is called, and gone once all steps are done.
  - a second resumer on the same file after a "crash" right after the mark: that chat isn't tried and is named in the notification; the untried ones resume.
  - a second planned restart with one resume paused before it is live and one chat untried: both are in the new list with their original `cutOff` and `queueHeld`.
  - `cutOff` → exactly one message; `queueHeld` → `releaseQueue: false`.
  - one failure → the others resume, and a connected client gets exactly one `NOTIFICATION_CREATED` naming it. Also when the only failed chat is a Master chat.
  - closed chat → skipped, no notification.
  - `resumeNow` on a waiting chat applies the same message and queue rules, and `start` doesn't try it again.
- [ ] **Step 2:** Implement, wire, tests pass.
- [ ] **Step 3: Real check** in the sandbox with three Claude chats: one idle with a queued message, one in a turn, one never used with a held first prompt. Commit with `force`, shut down, start again. All three come back; the second continues by itself.
- [ ] **Step 4:** Commit `feat(backend): resume chats after a restart`.
