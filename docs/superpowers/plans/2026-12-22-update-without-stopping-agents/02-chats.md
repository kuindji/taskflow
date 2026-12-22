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
    background: SdkBackgroundWork;
}
listActivity(): ChatActivity[]; // starting, live and closing chats
```

- [ ] **Step 1: Failing driver tests.** `background_tasks_changed` with one `local_bash` and one `local_agent` → `{ commands: 1, other: 1 }`; the next message with `tasks: []` → zeros (it replaces the set); an `ambient: true` task isn't counted; zeros after the process exits.
- [ ] **Step 2: Failing manager tests.** Open request → `needs-you`, also while a turn runs. Active turn, `dispatchingPrompt`, a steer in flight, `inFlightQueueOp` or a pending queue change → `working`. Starting or closing → `starting`. Idle → `null`. `since` is the turn's `startedAt`.
- [ ] **Step 3:** Implement. **Step 4:** Tests pass, `bun run typecheck` passes.
- [ ] **Step 5:** Commit `feat(sdk): report what each chat is doing`.

## Task 2.2: Hold sending

**Files:** Modify `sdk-session-manager.ts`; test in `sdk-session-queue.test.ts`.

**Produces:** `setSendingHeld(held: boolean): void` and `isSendingHeld(): boolean` on `SdkSessionManager`.

While held:
- `sendPrompt` always queues, for every client and mode. This includes prompts with neither `mode` nor `clientMessageId`, which are otherwise rejected when busy. Those would be stranded in a paused queue; here the queue moves again by itself.
- `canAutoDrain` and `canSteerNow` are false.
- `resumeQueue` and `promoteQueuedPrompt` throw `Taskflow is about to restart. This message will be sent afterwards.`
- Interrupt, answers, queue edits and closing work as usual. `queueHeld` isn't touched.

Releasing schedules a drain for every live chat.

- [ ] **Step 1: Failing tests.** Idle chat, held, prompt sent → `disposition: "queued"`, driver not called; release → driver called once with it. The same with a `callerCtx` and no `clientMessageId` (a chat's first prompt from the desktop). `mode: "steer"` during a turn → queued. Turn completes while held with two queued → nothing sent; release → sent in order. Stop during the hold with a queue → `queueHeld` true, and release sends nothing. Promote and resume-queue reject with the text above. A full queue still answers `Queue is full`.
- [ ] **Step 2:** Implement. **Step 3:** Tests pass.
- [ ] **Step 4:** Commit `feat(sdk): hold sending while a restart is pending`.

## Task 2.3: Resume a chat that never had a turn

**Files:** Modify `session-lifecycle.ts` (pass `resumeHasPriorTurns` for Claude too), `claude-driver.ts`, and `acp-driver.ts` if 1.2 found a failing agent.

- [ ] **Step 1: Failing tests.** Claude driver with `resumeNativeSessionId: X` and `resumeHasPriorTurns: false` → SDK options have `sessionId: X` and no `resume`. With `true` or absent → `resume: X`. For each ACP agent that failed in 1.2: the same input ends in a working fresh conversation, and the new native ID is reported through `onNativeSessionId`.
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
}): Promise<void>;
getStartedBy(sessionId: string): string | null;
// resumeSession gains a last parameter
opts?: { startedBySessionId?: string } // restores canSessionControl links
```

Put `message` at the head of the queue in one saved queue change, then dispatch that entry through `resumeQueue(sessionId, id)`. That call clears `queueHeld`, so when `releaseQueue` is false set it again before the turn can end. The admission limits don't apply to this message. An `uncertain` first entry stays on hold, and the message still goes out.

- [ ] **Step 1: Failing tests**, each on a chat hydrated from saved records with `queueHeld` true and queue [A, B]:
  - message + release → driver gets message, then A, then B, one per turn.
  - message, no release → driver gets the message only; A and B stay, `queueHeld` true.
  - no message + release → A, then B. No message, no release → nothing.
  - A is `uncertain`, message + release → message only; A stays on hold.
  - `unread: true`, no message → status `attention` until `visit`.
  - Resumed with `startedBySessionId: P` → `canSessionControl(P, chat)` is true.
- [ ] **Step 2:** Implement, tests pass.
- [ ] **Step 3:** Commit `feat(sdk): continue chats after a restart`.
