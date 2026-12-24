# 1. Backend

**Files**
- Modify: `packages/shared/src/constants.ts` (MSG), `packages/shared/src/types/sdk.ts`, `packages/shared/src/index.ts` if it lists exports
- Create: `packages/shared/src/utils/broadcast.ts` + `broadcast.test.ts`
- Modify: `packages/backend/src/services/sdk/sdk-session-manager.ts` (`sendPrompt`, `canSteerNow`)
- Create: `packages/backend/src/services/broadcast-service.ts`
- Modify: `packages/backend/src/handlers/session.ts`, `packages/backend/src/ws/mobile-policy.ts`, `packages/backend/src/index.ts`, `packages/backend/tests/fake-sdk.ts` (register the service)
- Test: `sdk-session-queue.test.ts` (new `describe("sending ahead")`), `packages/backend/src/services/__tests__/broadcast-service.test.ts`, `packages/backend/src/handlers/__tests__/session-broadcast.test.ts`

**Produces**

```ts
// MSG
SDK_BROADCAST_TARGETS: "sdk-session:broadcast-targets", // {} -> SdkBroadcastTargetsResponse
SDK_BROADCAST: "sdk-session:broadcast",                 // SdkBroadcastPayload -> SdkBroadcastResponse

interface SdkBroadcastTargetsResponse { count: number }
interface SdkBroadcastPayload {
    /** Chosen by the client and kept for a retry, so no chat gets the message twice. */
    broadcastId: string;
    text: string;
}
interface SdkBroadcastChat { sessionId: string; label: string }
interface SdkBroadcastResponse {
    /** Chats that have it. */
    sent: number;
    /** Chats that get it when their current turn ends. */
    queued: number;
    /** Taskflow is about to restart: `queued` goes out afterwards. */
    restarting: boolean;
    /** It waits in a queue that is on hold. */
    paused: SdkBroadcastChat[];
    failed: (SdkBroadcastChat & { error: string })[];
}

// shared/utils/broadcast.ts, for both apps
function broadcastTargetText(count: number, machine: string): string;
function broadcastResultLines(result: SdkBroadcastResponse): string[];
/** Shown when the count can't be loaded. */
const BROADCAST_UNAVAILABLE_TEXT = "Couldn't load the chats. This machine may need a Taskflow update.";
```

## Task 1: `sendPrompt` can send ahead of the queue

Add `ahead?: boolean` to the `opts` of `sendPrompt`: "Goes before everything that is queued, also when the queue is on hold." It only makes sense with `mode: "steer"`. What changes when it is set:

| Place | Change |
|---|---|
| `canSteerNow` | takes `ahead` and then ignores `queueHeld` |
| `willQueuePre` / `shouldQueue` | a non-empty or held queue is no reason to queue: only `isHeld(session)`, busy or `stopRaced` is |
| queue-full pre-check | skipped |
| `enqueuePrompt`, not for `deliveryState: "uncertain"` | puts the entry first and passes `bypassAdmissionCap: true` |
| the two checks after a rejected steer that decide on a fresh turn | ignore `queueHeld` and the queue's length |
| steer rejected with `SdkDefinitivePreDeliveryError` and no fresh turn possible | queues instead of throwing |
| `assertAndBindMobileMutationSync` | only checks (`assertMobileMutationSync`): one broadcast must not tie the phone to every chat, or unpairing it would revoke all their tokens |

Nothing changes without `ahead`. `handOverAfterRestart` already puts an entry before a head that is being drained; `drainNextQueuedPrompt` notices the new head and starts over.

- [ ] Write the failing tests, with the harness of `sdk-session-queue.test.ts` (`handle.prompts` holds `{ text, images }`; the lists below name the texts). `send(id)` is `manager.sendPrompt(id, "all", undefined, { mode: "steer", ahead: true })`:
  - idle: disposition `started`, `handle.prompts` is `["all"]`
  - idle with a held queue `["old"]`: `started`; afterwards the queue is still `["old"]` and held, also after the turn completes
  - working, steering, queue `["old"]`: `steered`; queue still `["old"]`
  - working, steering, queue held: `steered`
  - working, no steering, queue `["old"]`: `queued`; queue is `["all", "old"]`; after `turn.completed` `handle.prompts` ends with `"all"`
  - an open request: `queued` and first; goes out after the request is resolved and the turn ends
  - 20 queued messages: `queued` and first, no error
  - `steerImpl` throws `SdkDefinitivePreDeliveryError` during a turn: `queued`, first, not thrown
  - `steerImpl` throws `SdkSteerUnsupportedError`: `queued` and first
  - the turn completes while `steerImpl` is pending, which then throws `SdkDefinitivePreDeliveryError`: the agent gets it exactly once
  - the same with a held queue `["old"]`: the agent gets it at once, and the queue is still `["old"]` and held
  - sent by a phone: `getLinkedPhones` of the chat stays empty (call `mintAgentToken` first, it throws without one)
  - `setSendingHeld(true)`: `queued`; one delivery after release
  - the text `/compact` while working: `queued` and first
- [ ] Run `bun test packages/backend/src/services/sdk/__tests__/sdk-session-queue.test.ts`: the new tests fail.
- [ ] Implement. Run again: all pass, old ones included.
- [ ] Commit: `feat(backend): a message can go ahead of a chat's queue (TSK-78)`

## Task 2: the broadcast service

```ts
interface BroadcastServiceDeps {
    chats: Pick<SdkSessionManager, "listActivity" | "isLive" | "isClosing" | "isInternal" | "getStartedBy" | "isSendingHeld" | "sendPrompt">;
    /** Chats the last restart has yet to resume: `restartResumer.unfinishedEntries`. */
    listResuming: () => { sessionId: string; label: string }[];
    isMobileEligible: (sessionId: string) => Promise<boolean>;
    findLabel: (sessionId: string) => Promise<string | null>;
    /** Default 15 000: below the clients' 30 s request limit. */
    confirmTimeoutMs?: number;
}
interface BroadcastService {
    countTargets(ctx: ClientContext): Promise<number>;
    broadcast(payload: SdkBroadcastPayload, ctx: ClientContext): Promise<SdkBroadcastResponse>;
}
function createBroadcastService(deps: BroadcastServiceDeps): BroadcastService;
```

Targets: `listActivity()` (it leaves out internal chats, so scheduled runs too) where

- `isLive(id) && !isClosing(id)`
- the starter (`getStartedBy`) won't get it: it is null, not live, closing, or internal (a scheduled run)
- for a phone, `isMobileEligible(id)`

Chats that are still starting can't take a message. They aren't counted, but `broadcast` lists them in `failed` with "It was still starting.": the union by session id of those in `listActivity()` with the state `starting` and those in `listResuming()` that aren't live, without closing ones. The starter rule applies where the starter is known; before a resume it isn't. The phone rule applies to all. An entry of `listResuming` whose label lookup returns null was closed by the owner and is left out.

Send to all targets at the same time with `sendPrompt(id, text, ctx, { mode: "steer", ahead: true })`. Then: `started`/`steered` count as `sent`; `queued` counts as `queued`, or goes to `paused` when `listActivity()` then says `queueHeld` for it; a rejection goes to `failed` with its message. A send not settled after `confirmTimeoutMs` goes to `failed` with "It didn't confirm in time and may still get the message."; clear the timer otherwise. `restarting` is `isSendingHeld()`.

Nothing after the first send may reject: the dedupe forgets a failed run, and a retry would send everything again. A label that is missing, slow or fails to load is "Chat". Sends and label lookups start together and share one deadline of `confirmTimeoutMs`, so the reply always beats the clients' 30 s.

`broadcast` runs through `createLaunchDedupe` (10 min, 50 entries) with the key `${launchScope(ctx)}:${broadcastId}` and the text as fingerprint. Validate first: `assertLaunchKey(broadcastId, "broadcastId")`; `text` is a string that isn't blank ("Message is empty") and is at most `SDK_MAX_QUEUE_BYTES` in UTF-8 ("Message is too long").

- [ ] Failing service tests with a fake `chats`:
  - `countTargets` leaves out: a chat that is starting, one that is closing, one whose starter is live; it counts one whose starter is gone and one whose starter is closing
  - a chat started by a live internal chat is counted
  - a starting chat and one in `listResuming` are in `failed`, a closing one isn't; a chat in both lists is named once; one in `listResuming` whose label is null isn't named
  - a phone doesn't reach a chat it may not open
  - `findLabel` rejects or never settles: the result still comes, with "Chat", and a retry with the same id sends nothing
  - mixed outcomes give the right numbers, and one rejection doesn't stop the others
  - a send that never settles ends up in `failed` within `confirmTimeoutMs: 20`
  - the same `broadcastId` twice, also while the first is running: `sendPrompt` is called once per chat and both get the same result
  - blank and oversized texts are rejected, and nothing is sent
- [ ] Implement, run, pass.
- [ ] Failing handler tests with `createSdkSessionHarness`: two live chats get the text through `MSG.SDK_BROADCAST`; an `internal: true` session doesn't and isn't counted; a chat started with `startedBySessionId` of a live chat doesn't, and does once the starter is closed; the phone guard (`createMobileWsGuard`) lets both types through for a paired phone.
- [ ] Register both handlers in `session.ts` through a `broadcastService` dependency. In `mobile-policy.ts` add `MOBILE_BROADCAST_WS_TYPES`, allowed after the pairing checks, with a comment that the service checks each chat. `findLabel` uses `sessionLifecycle.findSession(id)` → `session.label`.
- [ ] Run all three test files: pass.

## Task 3: texts shared by both apps

- [ ] Failing tests for exact copy:
  - `broadcastTargetText(20, "Mac Studio")` → `"To all 20 chats on Mac Studio"`; 1 → `"To 1 chat on Mac Studio"`; 0 → `"No running chats on Mac Studio"`
  - `broadcastResultLines`: `{sent: 17, queued: 3}` → `["Sent to 17 chats.", "3 will get it when their current turn ends."]`; 1 and 1 → `["Sent to 1 chat.", "1 will get it when its current turn ends."]`; `sent: 0` leaves out the first line unless nothing else happened, then `["No running chats got it."]`
  - `restarting: true` and `queued: 20` → `"20 will get it after Taskflow restarts."`
  - paused → `"Waiting in a paused queue: Fix login, Docs."`; each failed chat is its own line, `"Docs: <error>"`
- [ ] Implement, pass. `bun run typecheck`, lint, `bun fmt` on the changed files.
- [ ] Commit: `feat(backend): broadcast a message to all running chats (TSK-78)`
