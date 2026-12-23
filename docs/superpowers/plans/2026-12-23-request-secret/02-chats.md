# Section 2: Chats

All in `packages/backend/src/services/sdk/sdk-session-manager.ts` unless named. Tests in `packages/backend/src/services/sdk/__tests__/sdk-secret-requests.test.ts`, with the fake handle from `sdk-session-queue.test.ts` (move it to a shared test helper instead of copying it).

**The idea:** a request, its answer and how far the answer got are one transcript item. Every change is one written record, so a crash can't leave a card that disagrees with its answer. A late answer doesn't go through `queuedPrompts`: the item itself says `delivery: "queued"`, and the chat sends it before anything in the queue.

## Task 2.1: Requests in the chat

**Produces** on `SdkSessionManager`:

```ts
/** Adds a pending item to the running turn (or the last one). Rejects when the chat isn't live or has 5 unsettled. */
openSecretRequest(sessionId: string, requestId: string, details: SecretRequestDetails): Promise<SdkSecretRequestItem>;
getSecretRequest(sessionId: string, requestId: string): SdkSecretRequestItem | null;
/**
 * The only way to change a request. `change` runs right before the write, with the newest item;
 * null leaves it alone. Resolves with the changed item, or null.
 */
changeSecretRequest(
    sessionId: string,
    requestId: string,
    change: (current: SdkSecretRequestItem) => SdkSecretRequestItem | null,
    callerCtx?: ClientContext,
): Promise<SdkSecretRequestItem | null>;
```

`SdkSessionManagerDeps` gains:

```ts
secretRequests?: {
    /** A tool call of this chat is waiting for an answer right now. */
    isWaiting(sessionId: string): boolean;
    stopRequested(sessionId: string): void;
    messageSent(sessionId: string): void;
    closing(sessionId: string): void;
    filesExist(files: Record<string, string>): Promise<boolean>;
};
```

Behaviour:
- **Written first, shown second.** Both methods run in the chat's `sessionQueue`. Inside it, right before the write: the chat is still the same live session, and a phone is still allowed (`assertMobileMutationSync`, as in `commitQueueChange`). Then append, then apply and send through the code driver events use, without writing twice. A failed write rejects and changes nothing, with one exception: the outcome of an answer that is `sending` applies in memory even so, is shown, and is written again once in the background. After a crash, replay makes it `unconfirmed` anyway. A missing owner is an error here, not a silent skip. `sessionQueue` isn't reentrant: nothing inside it waits for a driver, a tool call or another change, and code that already holds it (close, restore) uses a shared inner function that only appends.
- `pendingSecretChanges` counts changes that are asked for and not finished. It goes up before a change is put in line and down in a `finally`, whatever the result; at 0, `scheduleQueueDrain` runs. `canAutoDrain` and 2.3 need it to be 0, so nothing is sent while an answer or a Stop is being written. The last check before an automatic send of a queued message (~3341) looks at it too, and at a waiting answer, and then puts the message back the way it already does.
- "Open" means `isOpenSecretRequest` (1.1): pending, or an answer that may not have arrived. "Unsettled" is open, `queued` or `sending`; the limit of 5 counts those, so Stop can never bring back more than 5 cards. The state keeps a map of unsettled requests, filled in `applyEventToState` for replay and live alike. The end of a turn and a restart leave it alone, except that `hydrateFromPersistedLines` turns `delivery: "sending"` into `"unconfirmed"`.
- An open request makes `getGlobalSessionStatus` `attention` and counts as kind `"question"`. One helper returns count and oldest kind over `pendingRequests` and open secret requests; the live events, `pendingSummaryEvent`, `getPendingRequestCounts` and `getPendingRequestKinds` all use it. When a request opens, the event has `openedKind: "question"` and `openedRequestId`; the phone's alert ignores it otherwise.
- `session.status`, `canSteerNow`, `canAutoDrain`, `scheduleQueueDrain` and the drain checks don't look at open requests. `activityOf` says `needs-you` while `isWaiting`, otherwise a card changes nothing, so it doesn't hold up an update.
- `buildSnapshot` puts `openSecretRequests` into the base snapshot, before the space for items is worked out. Five of them at the size limit from 1.1 are about 100 KB.
- `interrupt` calls `stopRequested` after its last `turnId` and authorization checks, right before the driver is told to stop. A stop that returns early closes no card.
- `messageSent` is called when a message of the owner is accepted while a turn runs: steered in `sendPrompt`, queued in `sendPrompt`, and "Send now" in `executeReservedSteerPromote`. For the two steers that is right before the driver call.
- `markClosing` calls `closing`, then cancels pending requests in memory and tells clients, like `cancelPendingRequests`, before `enterClosing`. The write is best effort. `stopSession` without `markClosing` (shutdown) cancels nothing.
- `restoreClosedChat` in `session-lifecycle.ts`, between `returnTranscript` and `reserveResume`, settles requests that are still unsettled in the transcript: pending → `cancelled`; queued or sending → `unconfirmed`, and unconfirmed stays. A chat also goes to history when its agent's process ends by itself, and a saved answer must not be lost with it. This also covers chats that weren't live when they were closed; until then their history says `Not answered`, which is true.

- [ ] **Step 1: Failing tests** for each line above, plus: the client hears of a card only after its line is in the file; a write that fails shows no card; two changes at once run one after the other and the second sees the first's result; a phone revoked between the call and the write is refused; 5 unsettled, two of them `queued` → the sixth rejects; with one open and no turn, `sendPrompt` starts a turn, a steer goes through during a turn, and a queued message is sent when the turn completes; an open request survives a shutdown and a resume, and counts right after the resume; an approval already open, then a card opens → `openedKind` and `openedRequestId` are the card's; a stop with an old `turnId`, and one whose turn ends during the hold, call no hook; five cards at the size limit with a full queue and a long history → the snapshot stays within `SDK_MAX_SNAPSHOT_BYTES` and has all five.
- [ ] **Step 2:** Implement, tests pass. The existing SDK suites pass unchanged.
- [ ] **Step 3:** Commit `feat(sdk): keep an agent's key requests in the chat`.

## Task 2.2: Long transcripts keep open requests

**Files:** Modify `packages/backend/src/services/task-store.ts` (`compactSdkLogBuffer`); test next to its existing compaction tests.

- [ ] **Step 1: Failing test.** A log above the keep limit whose dropped part holds: one unsettled request of each kind (pending, `queued`, `sending`, `unconfirmed`), one pending there but saved and sent in the kept part, and one saved and sent. After compaction the unsettled four have their last upsert in full, the fifth is only the kept record, the sixth isn't pinned, and the result stays within `keepBytes`.
- [ ] **Step 2:** Pin them the way `session.config` is pinned. Tests pass.
- [ ] **Step 3:** Commit `fix(backend): keep open key requests when a transcript is trimmed`.

## Task 2.3: Deliver a late answer

Private `deliverSecretAnswer(session): boolean`, called first thing in `scheduleQueueDrain`; true means one is on its way and the queue waits. `scheduleQueueDrain` is also called after a change to `delivery: "queued"`. It takes the oldest item with `delivery: "queued"`.

- **When:** only when the chat is idle, as a new turn. The conditions are those of `canAutoDrain`, minus `queueHeld` and anything about `queuedPrompts`. In a running turn the answer waits for its end. It is never steered: Codex keeps a steer to itself until the turn ends and loses it in a Stop. The queue and its hold stay as they were.
- **Reserve first:** note `stopGeneration` and set `dispatchingPrompt` before the first `await`, so other sends queue up and `settleSends` waits. Check the files, write `sending`, then in the tick of the driver call check again: same live session, no restart hold, no Stop. Stopped → `unconfirmed`; another reason → `queued`. Then `handle.sendPrompt`. A `finally` clears the reservation and calls `scheduleQueueDrain`.
- **Files gone** (24 hours passed): back to `pending` without `files`, so the card asks again.
- **Afterwards** it stays `sending` until the agent shows it has it: the first output of the agent in that turn (not a `user_message`, `secret_answer` or `error` item), or the turn's completion with status `completed` → `sent`. A rejected `sendPrompt`, or a turn that fails, is interrupted or loses its process before that → `unconfirmed`. Nothing is resent by itself.
- **Stop** (`interrupt`, in the tick where it raises `stopGeneration`) and a failed turn ask for a change of every unsettled request: `queued` → `unconfirmed`, others stay. It runs after an answer that is just being written, so it catches that one too: the owner's Stop must not be followed by a new turn. An `interrupted` turn that comes from a shutdown or restart leaves them `queued`.
- **After a resume:** a manual one delivers once the chat is published. When `restart-resumer.ts` resumes a chat, its continue message goes first, unless the owner has started a turn in between: it passes `continues: true` through `resumeSession`, and answers wait until `continueAfterRestart` has returned `done` on any of its paths, or has failed.
- **What the chat shows:** drivers report the text as a `user_message`, with the same `id` if they repeat it. `normalizeUpsertEvent` turns one that `readSecretAnswerMessage` recognises, and whose request exists in this chat, into a `secret_answer` item with the same `id`, `turnId` and `createdAt`; later user messages with that `id` are ignored. So clients of any version never get the text, and it never names a chat.

- [ ] **Step 1: Failing tests.** Idle; idle with a held queue (driver called once with the answer, `queueHeld` still true, the queued message not sent, also after that turn completes); a running turn → never steered, sent when it completes, before an older queued message; an approval is open while idle → sent once it is resolved; `sendingHeld` → stays `queued`, sent after release; the backend dies while `queued` → sent after Resume, once; dies while `sending` → `unconfirmed` after Resume, not resent; a planned restart with a cut-off turn and a queued answer → the continue message's turn first, then the answer, then the queue; `sendPrompt` rejects → `unconfirmed`; it resolves and the turn then fails with no output or only an `error` item → `unconfirmed`, with output → `sent`; the write after a rejected `sendPrompt` fails → the card is there all the same; a turn ends while a card is being dismissed → the queued message is still sent; Stop with one `queued`, and Stop during the write of `queued`, during the file check and during the write of `sending` → `unconfirmed`, the driver isn't called; files gone → `pending`; the live events, the transcript file and a snapshot have one `secret_answer` and no `user_message`, also when the driver repeats it; a turn that ends while an answer is being written, and an answer saved while a queued message is about to go out → the answer goes first; the agent's process ends while `queued` and the chat is restored from history → `unconfirmed`, "Send again" delivers it; the owner typing the same text with an unknown request id stays a normal message.
- [ ] **Step 2:** Implement, tests pass.
- [ ] **Step 3:** Commit `feat(sdk): send a late answer to the agent`.
