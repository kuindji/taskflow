# 1. Sender and delivery

**Files**
- Modify: `packages/shared/src/types/sdk.ts`
- Create: `packages/backend/src/services/sdk/agent-message.ts`
- Modify: `packages/backend/src/services/sdk/sdk-session-manager.ts`
- Test: `packages/backend/src/services/sdk/__tests__/agent-message.test.ts`, `sdk-session-queue.test.ts` (new `describe("a message from another agent")`), `sdk-secret-requests.test.ts`

**Produces**

```ts
// shared/types/sdk.ts
/** The agent that wrote a message. Absent: the owner did. */
export interface SdkMessageSender {
    sessionId: string;
    /** The sender's chat name when it wrote. */
    label: string;
    /** False for an agent in a terminal, which can't get an answer. */
    canReply: boolean;
}
// new optional field on SdkUserMessageItem and SdkQueuedPrompt:
sender?: SdkMessageSender;

// agent-message.ts
function withSenderLine(sender: SdkMessageSender | undefined, text: string): string;
function readSenderLine(text: string): { sender: SdkMessageSender; text: string } | null;

// SdkSessionManager
sendPrompt(..., opts: { ...; sender?: SdkMessageSender })
/** The last turn was stopped and none has started since. */
isStopped(sessionId: string): boolean;
```

## Task 1: the sender line

The two forms, followed by an empty line and the text:

```
[Taskflow: the agent in chat "<label>" (<sessionId>) sent this message, not the user. Reply with Taskflow's chat_send tool.]
[Taskflow: the agent in chat "<label>" (<sessionId>) sent this message, not the user. It runs in a terminal and can't receive a reply.]
```

The label goes in with `JSON.stringify`, so it is one line, and is read back with `JSON.parse`. The session ID matches `[\w-]+`. The match is anchored at the start and takes exactly one line and one empty line off.

- [ ] Write the failing tests in `agent-message.test.ts`:
  - both forms round-trip: `readSenderLine(withSenderLine(sender, "hi"))` equals `{ sender, text: "hi" }`
  - labels `Fix "iPad" [layout]`, `a\nb`, `back\\slash` and `)` round-trip
  - text `/compact` gets the line, so the result doesn't start with `/`
  - `withSenderLine(undefined, "hi")` is `"hi"`
  - `readSenderLine` gives null for plain text, for the line in the middle of a text, and for a line with a broken label
  - a body that itself starts with a sender line keeps it: only the first is taken off
- [ ] Run `bun test packages/backend/src/services/sdk/__tests__/agent-message.test.ts`; expect failures for the missing module.
- [ ] Implement, run again; expect a pass.

## Task 2: the manager carries the sender

| Place in `sdk-session-manager.ts` | Change |
|---|---|
| `buildEntry` in `sendPrompt` | adds `sender` |
| `parsePersistedQueuedPrompt`, `cloneQueuedPrompt` | read back and copy `sender`; a malformed one is dropped, the message stays |
| size estimate before queueing | includes `sender` |
| the four hand-offs of a message: `startImmediately`, the steer in `sendPrompt`, `drainNextQueuedPrompt`, the steer of a queued message | the driver gets `withSenderLine(entry.sender, entry.text)`; so do `validatePrompt` and every `canSteerNow`, the one in `promoteQueuedPrompt` included |
| `normalizeUpsertEvent`, `user_message` | without a `sender` on the item, `readSenderLine(text)` sets `sender` and the clean text; an item that has one is left alone |
| editing a queued message | the edit deletes `sender`: the words are the owner's now |

`onUserMessage` gets the clean text already, because it runs on the normalized event. Records on disk hold the clean text and `sender`.

- [ ] Write the failing tests with `QueueFakeHandle`. `from = { sessionId: "s-astra", label: "Astra: iPad", canReply: true }`, `send(id)` is `manager.sendPrompt(id, "need the iPad", undefined, { mode: "steer", sender: from })`:
  - idle: `started`; `handle.prompts[0].text` is `withSenderLine(from, "need the iPad")`
  - working with `activeSteering`: `steered`; `handle.steers[0].text` has the line
  - working without it: `queued`; the queue entry's `text` is `"need the iPad"` and its `sender` equals `from`; after the turn completes the prompt has the line
  - a driver event `user_message` with the line: item text is clean, `sender` equals `from`, `onUserMessage` got the clean text; the same event again under the same ID changes nothing
  - the queue and the item survive persisting and hydrating, with `sender`
  - an owner's edit removes `sender`, and the prompt that goes out has no line
  - two messages of the owner are queued: the agent's goes third
- [ ] Run `bun test packages/backend/src/services/sdk/__tests__/sdk-session-queue.test.ts`; expect the new tests to fail.
- [ ] Implement, run again; expect a pass.

## Task 3: stopped chats, secret cards, and a steer that comes too late

`isStopped`: the chat is live, the last entry of `session.turns` has status `interrupted`, and nothing is on its way: `activeTurnId` is null, `dispatchingPrompt` is false, `inFlightQueueOp` is null, `recoveryHold` is off and `pendingRequests` is empty. The status comes from the transcript, so it holds after a restart. While a new turn is being handed over, `activeTurnId` is still null and the last turn still `interrupted`: without the other checks the message would put a working chat's queue on hold.

With `sender` set, in `sendPrompt`:

- `isStopped` → `enqueuePrompt({ forceHold: true })`. Check it in the synchronous part, next to `shouldQueue`, and again in both branches after a rejected steer (`SdkSteerUnsupportedError`, `SdkDefinitivePreDeliveryError`): the turn may have been stopped meanwhile, also without `interrupt()`. There `canStartInstead()` is false for a stopped chat, and the enqueue gets `forceHold`. The disposition is `queued`.
- `secretRequests.isWaiting(sessionId)` → it can't steer. It is queued.
- `secretRequests.messageSent` is not called, neither when queueing nor when steering.
- A steer rejected with `SdkDefinitivePreDeliveryError`, when no fresh turn can start → `enqueuePrompt()`, as with `ahead`, instead of throwing. But if the chat is closing by then (`closed`, `ingestionClosed` or in `closingSessionIds`), it rethrows: `commitQueueChange` doesn't check for closing, and the sender would hear "queued" from a chat that is going away.

Without `sender` nothing changes. The owner's "Send now" on a queued message still calls `messageSent`: that is the owner's action.

- [ ] Write the failing tests:
  - stopped, queue empty: `queued`, `queueHeld` is true, `handle.prompts` stays as it was; `resumeQueue` then sends it with the line
  - the same after hydrating the stopped chat into a new manager
  - after a stop the owner sends a message and its turn completes: an agent's next message is `started`
  - a turn that failed is not a stop: `started`
  - a stopped chat gets the owner's next message, and `sendImpl` hasn't settled: an agent's message is `queued`, `queueHeld` stays false, and it goes out when that turn ends
  - `steerImpl` completes the turn as `interrupted` and rejects with `SdkDefinitivePreDeliveryError`, and the same with `SdkSteerUnsupportedError`: `queued`, `queueHeld` is true, no turn starts
  - `steerImpl` rejects with `SdkDefinitivePreDeliveryError` after `stopSession` began: `sendPrompt` rejects and the queue stays empty
  - a card is waiting in a running turn (`sdk-secret-requests.test.ts`): the message is `queued`, `messageSent` was not called, the call still waits; an owner's message in the same place steers and ends the wait, as today
  - `steerImpl` rejects with `SdkDefinitivePreDeliveryError` while the turn is still marked active: `queued`, one entry, and it goes out once when the turn ends
- [ ] Run both files; expect failures. Implement; expect a pass.
- [ ] Run `bun test packages/backend/src/services/sdk/__tests__` and `bun run typecheck` (or the repo's equivalent in `package.json`); lint and format the changed files.
- [ ] Commit: `feat(chat): a message can come from another agent (TSK-88)`
