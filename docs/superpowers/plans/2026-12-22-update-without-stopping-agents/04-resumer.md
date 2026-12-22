# Section 4: Chats come back

## Task 4.1: The resumer

**Files:** Create `packages/backend/src/services/restart-resumer.ts` and its test. Modify `index.ts`, `handlers/session.ts`, `api/routes/session-routes.ts`.

**Consumes:** `RestartResumeFile`, `resumeSession(..., { startedBySessionId })`, `continueAfterRestart`.

**Produces:**

```ts
interface RestartResumer {
    start(): Promise<void>; // settles when every listed chat was tried
    /** Resumes a listed, untried chat right away; null when it isn't one. */
    resumeNow(sessionId: string, cols?: number, rows?: number, ctx?: ClientContext): Promise<string> | null;
    pendingEntries(): RestartResumeEntry[];
}
const RESTART_RESUME_CONCURRENCY = /* from Section 1 */;
```

Order: cut-off, then `queued`, then the rest; chats with `heldChats` in a second pass. For each chat:
1. Remove its entry from the file and save. If that save fails, stop and report the remaining chats as not resumed: trying anyway could repeat them after a crash.
2. Skip it silently if its session is gone or no longer `interrupted`.
3. `resumeSession`, then `continueAfterRestart` with `releaseQueue: !queueHeld` and `unread`.

`message` is the continue text when `cutOff`, otherwise null. Chats with `heldChats` get their message after the second pass's resumes: `Taskflow has restarted. The chats you started are running now: <labels>.`, plus ` These didn't start: <labels>.` when some failed. When also cut off, it follows the continue text after a blank line. Held chats that were closed meanwhile are left out; if none are left, that part is dropped.

Failures: one notification through `NotificationStore.create`, on the first failed chat's project, task and session: `Couldn't resume 2 chats after the restart: Fix login, Review PR`. Check that a notification for a Master chat (no project) shows in the popover, and fix that if it doesn't.

`SESSION_RESUME` and `POST /api/sessions/:id/resume` try `resumeNow` first. Mobile callers go through the same mobile checks as `resumeSession`.

`start()` runs after the server listens and flows are recovered. Startup doesn't wait for it.

- [ ] **Step 1: Failing tests** with a fake lifecycle and manager:
  - order and concurrency limit; a parent's message comes after its held chat has resumed.
  - the entry is gone from the file before `resumeSession` is called.
  - a second resumer on the same file after a "crash" mid-way tries only the untried chats.
  - `cutOff` → exactly one message; `queueHeld` → `releaseQueue: false`.
  - one failure → the others resume, one notification names it.
  - closed chat → skipped, no notification.
  - `resumeNow` on a waiting chat applies the same message and queue rules, and `start` doesn't try it again.
  - `pendingEntries` during a run holds only untried chats.
- [ ] **Step 2:** Implement, wire, tests pass.
- [ ] **Step 3: Real check** in the sandbox with three Claude chats: one idle with a queued message, one in a turn, one never used with a held first prompt. Commit with `force`, shut down, start again. All three come back; the second continues by itself.
- [ ] **Step 4:** Commit `feat(backend): resume chats after a restart`.
