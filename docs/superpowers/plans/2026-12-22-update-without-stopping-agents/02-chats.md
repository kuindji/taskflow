# Section 2: Chats

Tests go in `packages/backend/src/services/sdk/__tests__/`. Use the fakes already in `sdk-session-queue.test.ts` and `claude-driver.test.ts`.

## Task 2.1: Know what a chat is doing

**Files:** Modify `services/sdk/types.ts`, `services/sdk/claude-driver.ts`, `services/sdk/sdk-session-manager.ts`. Create `packages/shared/src/types/restart.ts` (export from `index.ts`).

**Produces:**

```ts
// shared/types/restart.ts
type ChatBusyState = "needs-you" | "working" | "background" | "starting";

// sdk/types.ts
interface SdkBackgroundWork { commands: number; other: number }
// SdkDriverHandle gains:
backgroundWork?(): SdkBackgroundWork; // absent = the agent can't tell

// SdkSessionManager
interface ChatActivity {
    sessionId: string;
    /** Ignores background work; the caller decides what that means. Null = nothing running. */
    state: Exclude<ChatBusyState, "background"> | null;
    since: string | null; // ISO start of the running turn
    turnActive: boolean;  // a turn is running or a request is open; queue writes alone don't count
    sendUnconfirmed: boolean; // a driver send was issued and hasn't settled
    hasTurns: boolean;    // the chat has had at least one turn
    queueHeld: boolean;   // true from the moment a hold is wanted, also while its save is pending
    stopped: boolean;     // the owner pressed Stop since this process started or resumed the chat
    background: SdkBackgroundWork;
}
listActivity(): ChatActivity[]; // starting, live and closing chats
/** Chats whose turn started after stopping began (Section 3). */
turnsStartedWhileStopping(): string[];
```

- [ ] **Step 1: Failing driver tests.** `background_tasks_changed` with one `local_bash` and one `local_agent` → `{ commands: 1, other: 1 }`; the next message with `tasks: []` → zeros (it replaces the set); an `ambient: true` task isn't counted; zeros after the process exits.
- [ ] **Step 2: Failing manager tests.** Open request → `needs-you`, also while a turn runs. Active turn, `dispatchingPrompt`, a steer in flight, `inFlightQueueOp` or a pending queue change → `working`. Starting or closing → `starting`. Idle → `null`. `since` is the turn's `startedAt`. A queue write that hangs on an unused chat → `working`, `turnActive: false`, `sendUnconfirmed: false`. A Codex `turn/start` whose reply is delayed → `working`, `sendUnconfirmed: true`, both for a direct send and for a queued one. `turn.started` arriving after stopping began and before the chat is closed → listed by `turnsStartedWhileStopping()`. A failed turn or Stop with a queue, its save paused → `queueHeld: true` at once.
- [ ] **Step 2b: Failing test for a send cut off by a stop.** Direct send, driver reply delayed, chat stopped → after a resume the text and its images are in the queue as `uncertain`, on hold, ahead of messages queued after it, and nothing is sent. An uncertain steer already does this when its session ends (the direct disk write in `sendPrompt`); share that code. A definitive failure still only rejects. A queued send has its own checkpoint and isn't duplicated.
- [ ] **Step 3:** Implement. **Step 4:** Tests pass, `bun run typecheck` passes.
- [ ] **Step 5:** Commit `feat(sdk): report what each chat is doing`.

## Task 2.2: Hold sending

**Files:** Modify `sdk-session-manager.ts`; test in `sdk-session-queue.test.ts`.

**Produces:** `setSendingHeld(held: boolean): void` and `isSendingHeld(): boolean` on `SdkSessionManager`.

While held:
- `sendPrompt` always queues, for every client and mode. This includes prompts with neither `mode` nor `clientMessageId`, which are otherwise rejected when busy. Those would be stranded in a paused queue; here the queue moves again by itself.
- `canAutoDrain` and `canSteerNow` are false.
- `resumeQueue` and `promoteQueuedPrompt` throw `Taskflow is about to restart. This message will be sent afterwards.`
- `editQueuedPrompt` with `promote: true` (the composer's edit-and-send) saves the edit, keeps the queue as it was, and returns that text as `promoteError`.
- Interrupt, answers, plain queue edits and closing work as usual. `queueHeld` isn't touched.
- A send already reserved when the hold starts may go out. It shows as `working`, so the wait covers its turn.

Releasing schedules a drain for every live chat.

`createSessionWithMeta` sends a chat's first prompt without awaiting it and only logs a failure. While held, it must await the queueing and fail the creation (removing the new session) if the queue can't be saved. Otherwise the starting agent is told the chat will start later, and the chat comes back empty.

- [ ] **Step 1: Failing tests.** Idle chat, held, prompt sent → `disposition: "queued"`, driver not called; release → driver called once with it. The same with a `callerCtx` and no `clientMessageId` (a chat's first prompt from the desktop). `mode: "steer"` during a turn → queued. Turn completes while held with two queued → nothing sent; release → sent in order. Stop during the hold with a queue → `queueHeld` true, and release sends nothing. Promote and resume-queue reject with the text above. Edit with `promote: true` on an idle chat → edit saved, driver not called, `promoteError` set. A full queue still answers `Queue is full`. Through the real `createSession`, held: with the queue write paused, creation hasn't returned; with it failing, creation rejects and no session is left; not held, creation still returns before the driver finishes sending.
- [ ] **Step 2:** Implement. **Step 3:** Tests pass.
- [ ] **Step 4:** Commit `feat(sdk): hold sending while a restart is pending`.

## Task 2.3: Resume a chat that never had a turn

**Files:** Modify `session-lifecycle.ts` (pass `resumeHasPriorTurns` for Claude too) and `claude-driver.ts`. `acp-driver.ts` stays as it is: in 1.2 unused `opencode` and `antigravity` chats resumed and answered. `kimi` couldn't be tested (not logged in), so don't guess a fix for it.

- [ ] **Step 1: Failing tests.** Claude driver with `resumeNativeSessionId: X` and `resumeHasPriorTurns: false` → SDK options have `sessionId: X` and no `resume`. With `true` or absent → `resume: X`.
- [ ] **Step 2:** Implement, tests pass. **Step 3:** Check once against a real Claude chat.
- [ ] **Step 4:** Commit `fix(sdk): resume chats that never had a turn`.

## Task 2.4: Continue after a restart

**Files:** Modify `sdk-session-manager.ts`, `session-lifecycle.ts`; test in `sdk-session-queue.test.ts`.

**Produces:**

```ts
// SdkSessionManager
continueAfterRestart(sessionId: string, opts: {
    message: string | null; // sent before anything in the queue
    releaseQueue: boolean;  // false keeps the rest of the queue on hold
    unread: boolean;        // sets the "finished, not read yet" mark
    mayHandOff: () => boolean; // asked in the tick of the hand-off
}): Promise<"done" | "paused">; // paused: nothing was sent or released; call again later
getStartedBy(sessionId: string): string | null;
restoreStartedBy(sessionId: string, startedBySessionId: string): void; // canSessionControl link
```

A chat resumed with a queue has `queueHeld` true. Wait until no queue change is pending, then do all of this in one tick, with no `await` in between:
1. `mayHandOff()` is false, or sending is held for a second restart → return `paused`. Nothing has changed.
2. `stopGeneration` isn't 0: the owner pressed Stop since the resume → send nothing, keep the hold, return `done`.
3. If there is a `message` and the chat is busy again (the owner sent something since the resume), save the message as the first entry of the queue, release the queue in the same save under the conditions of the next step, and return `done`. Codex would take a message during a turn, keep it to itself and lose it in a stop.
4. With `releaseQueue`, unless a turn has failed since the resume, set `queueHeld = false` in memory and an in-memory `recoveryHold`, which makes `canAutoDrain` and `canSteerNow` false.
5. Hand `message`, if any, straight to the driver (`dispatchingPrompt` set, no queue entry).

When the send settles, save the queue with its current `queueHeld` value, clear `recoveryHold` and schedule a drain. Because `queueHeld` is already false in memory, a Stop or a failed turn during the send sets it again through today's code, and the drain then releases nothing. Nothing needs saving before the send: a crash in between resumes with the queue on hold anyway. If the send fails, set `queueHeld` and reject, so the resumer reports the chat. Don't use `resumeQueue`: it would let the next message out first. An `uncertain` first entry stays on hold, and the message still goes out.

`restoreStartedBy` only sets the link. Don't pass `startedBySessionId` to `createSession` on resume: it calls `getStartingSession`, which throws unless the parent is already live, and children resume first.

- [ ] **Step 1: Failing tests**, each on a chat hydrated from saved records with `queueHeld` true and queue [A, B]:
  - message + release → driver gets message, then A, then B, one per turn.
  - message, no release → driver gets the message only; A and B stay, `queueHeld` true. Also with a driver that reports the turn completed before `sendPrompt` resolves.
  - no message + release → A, then B. No message, no release → nothing.
  - message + release, and the driver reports a failed turn before `sendPrompt` resolves → A and B stay, `queueHeld` true. The same with Stop pressed while `sendPrompt` is pending, while the queue save after it is pending, and before the hand-off (then the driver gets nothing).
  - `mayHandOff` false, also when it turns false while a queue change is pending → `paused`, driver not called, `queueHeld` true. A second call with true → message, A, B, each once.
  - message + release, and `sendPrompt` rejects → the call rejects, A and B stay on hold.
  - A is `uncertain`, message + release → message only; A stays on hold.
  - `unread: true`, no message → status `attention` until `visit`.
  - Child resumed before its parent P through the real `resumeSession`, then `restoreStartedBy(child, P)` → once both are live, `canSessionControl(P, child)` is true.
- [ ] **Step 2:** Implement, tests pass.
- [ ] **Step 3:** Commit `feat(sdk): continue chats after a restart`.
