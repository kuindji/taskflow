# Section 3: Registration and sending

### Task 3.1: The phone's registration

**Files:**
- Modify: `packages/shared/src/types/mobile.ts`, `packages/shared/src/constants.ts`, `packages/backend/src/services/mobile-auth.ts`, `packages/backend/src/handlers/mobile.ts`, `packages/backend/src/ws/mobile-policy.ts`
- Test: `packages/backend/src/services/__tests__/mobile-auth.test.ts`; create `packages/backend/src/handlers/__tests__/mobile-push.test.ts`

**Interfaces — Produces:**

```ts
// shared
MSG.MOBILE_PUSH_REGISTER = "mobile:push-register"
export interface PushRegistration { token: string; bundleId: string; environment: "development" | "production" }
export interface MobilePushRegisterPayload { registration: PushRegistration | null; alerts: PhoneAlertSettings }
export interface MobilePushRegisterResponse { key: "set" | "missing"; lastError: string | null }

// MobileAuthService
setPush(mobileSessionId: string, push: MobilePushRegisterPayload): Promise<void>;
pushTargets(): Array<{ mobileSessionId: string; deviceName: string; registration: PushRegistration; alerts: PhoneAlertSettings }>;
notePushResult(mobileSessionId: string, token: string, result: Exclude<ApnsResult, { reason: "not-wanted" }>): Promise<void>;
```

- The registration is an optional `push` field of `StoredMobileSession`. A malformed one is dropped on load; the pairing stays.
- `setPush` removes the same token from every other pairing. An unchanged registration isn't written again.
- `pushTargets` leaves out expired pairings and must not extend them (`isSessionActive`, not `touchSession`).
- `notePushResult`: `ok` clears `lastError`; `bad-token` drops the registration, only if the token is still that one; every failure stores its message.
- `lastError` is a field of the pairing beside the registration, so it survives dropping the registration and registering again. Only a successful send clears it.
- Validation: token `/^[0-9a-f]{64,200}$/i`, bundle ID `/^[A-Za-z0-9.-]{1,155}$/`, booleans for the three switches.
- The message is for phones only: a desktop caller gets `Only a paired phone can register`. The sender's own `mobileSessionId` is used, never one from the payload.
- `MobileDeviceSummary` doesn't change: the token never leaves the backend.

- [ ] Write the failing tests: store, reload, replace; `null` registration; the same phone paired twice leaves one target; revoke and expiry leave none; a late `bad-token` for an old token keeps the new one; a file from before this field loads; each validation; the desktop refusal; the response with and without a key.
- [ ] Run both files. Expected: FAIL. Implement. Run again. Expected: PASS.
- [ ] Commit: `feat(backend): phones register for notifications`.

### Task 3.2: What the chat manager reports

**Files:**
- Modify: `packages/backend/src/services/sdk/sdk-session-manager.ts`
- Test: `packages/backend/src/services/sdk/__tests__/sdk-session-manager.test.ts`

**Interfaces — Produces:**

```ts
// SdkSessionManagerDeps
onRequestOpened?: (sessionId: string, request: { requestId: string; kind: SdkPendingAttentionKind }) => void;
onUnseenOutcome?: (sessionId: string, outcome: string) => void;
// SdkSessionManager
hasPendingRequest(sessionId: string, requestId: string): boolean;
isWaitingUnseen(sessionId: string, outcome: string): boolean; // same outcome, status "attention", no pending request
// both are false for a closing or replaced session
```

- `onRequestOpened` fires in the `request.opened` branch of `updateStatusAndPendingBroadcasts`.
- `onUnseenOutcome` fires every time `isWaitingUnseen` turns from false to true for the current outcome, so an outcome that stopped qualifying during the delay gets another chance. The notifier makes sure it is sent once. One private method decides; `publishStatus` calls it **before** its early return for an unchanged status, and `publishCurrentStatus("all")` calls it for the first publication. The early return would otherwise hide this case: a turn ends with background work running, a request opens (`attention`), the work ends, and the request is resolved (`attention` again with the same outcome).
- The outcome that the hand-off after a restart sets (near line 4194) is remembered as never to be reported.
- A callback that throws is logged and changes nothing.

- [ ] Write the failing tests: one call per opened request; a finished turn; none for a stopped turn; none while background work runs, then one when it ends without waking the agent; none when it wakes the agent; one more when a request opened and was resolved after the outcome was reported; the order described above gives one; an outcome whose background work starts counting again (a dev server unregistered while it runs) and then ends is reported again; a chat whose first turn ends before it is published gives one; none for the restart outcome, also after a later request is resolved; a throwing callback doesn't disturb the turn.
- [ ] Run. Expected: FAIL. Implement. Run the whole file. Expected: PASS.
- [ ] Commit: `feat(backend): report requests and unseen outcomes`.

### Task 3.3: When to send

**Files:**
- Create: `packages/backend/src/services/push/push-notifier.ts`, `packages/backend/tests/services/push-notifier.test.ts`
- Modify: `packages/backend/src/index.ts`

**Interfaces — Consumes:** 1.1, 2.1, 2.2, 3.1, 3.2. **Produces:**

```ts
export interface PushNotifier {
    requestOpened(sessionId: string, request: { requestId: string; kind: SdkPendingAttentionKind }): void;
    outcomeUnseen(sessionId: string, outcome: string): void;
    sendTest(): Promise<PushTestResponse>;
    dispose(): void;
}
export function createPushNotifier(deps: {
    keyStore: PushKeyStore; client: ApnsClient; auth: Pick<MobileAuthService, "pushTargets" | "notePushResult">;
    isMobileEnabled: () => boolean;
    isVisibleToMobile: (sessionId: string) => boolean; // sessionLifecycle.isSessionVisibleToMobileBroadcast
    findSession: (sessionId: string) => Promise<{ session: SessionRef; owner: SessionOwnerRef } | null>;
    taskStore: Pick<TaskStore, "getTask" | "getProject">;
    chats: Pick<SdkSessionManager, "hasPendingRequest" | "isWaitingUnseen">;
    schedule?: (run: () => void, delayMs: number) => () => void;
}): PushNotifier;
// shared
export interface PushTestResponse { results: Array<{ deviceName: string; ok: boolean; message: string | null }> }
```

- One private check, `stillWanted(alert, mobileSessionId)`, decides for one phone: still pending or still unseen, Mobile Access on, `isVisibleToMobile`, the chat is in an active top-level task or in a project (no subtasks, no Master), the pairing is still in `pushTargets()` with a registration, and `wantsSessionAlert` with the chat's value at that moment. Read everything asynchronous first (key, session, task) and make the synchronous checks (pending or unseen, Mobile Access, visibility, pairing and registration) in `mayStart`. Accepted: a chat moved into a subtask or switched off in the few milliseconds between reading its record and sending may still notify once.
- It runs after the delay (2 s, 5 s), and again before a retry. A result with `retryAfterMs` gets one retry with the current registration, never after the alert's expiry (1 hour from the event).
- Phones are sent to independently of each other. A request or outcome is sent to a phone once: remember the last outcome sent per chat and phone, and forget it when the chat closes.
- `collapseId` is the session id. The text comes from `sessionAlertText`.
- With no target or no key, it stops before reading the Keychain or the chat.
- Nothing is awaited by the caller. `not-wanted` ends there: no record, no warning, no retry. Every other result, good or bad, goes to `notePushResult`; a failure also gives one `console.warn` without token or text.
- `dispose` cancels what is waiting, retries included.
- `sendTest` ignores the switches and sends `Taskflow can reach this device.` with only `device` in its data and no retry.

- [ ] Write the failing tests with fakes and a manual clock: the owner's case (everything off, one chat on, its chained chat on, another chat default → two sends); Off beats enabled; request answered at 1.9 s; chat viewed at 4.9 s; chat closed while waiting; switch changed while waiting; subtask, archived task, Master and project chats; Mobile Access off; two phones with different switches; a send that never settles doesn't stop the next alert; the phone is revoked, or the request answered, while the key is being read and while a retry waits → nothing more is sent; a request answered while the connection opens → `lastError` stays as it was; an owner being removed; the same outcome reported twice → one send, and reported again after its first check skipped it → one send; a retry after 15 minutes for a request still open; an untitled task with a description → the payload doesn't contain the description; `bad-token` reaches `notePushResult`; dispose.
- [ ] Run. Expected: FAIL. Implement and wire it in `index.ts` (created before the manager through a ref, like `attachmentsRef`; disposed at shutdown). Run again. Expected: PASS.
- [ ] Commit: `feat(backend): notify phones when an agent needs the owner`.

### Task 3.4: Requests for the desktop

**Files:**
- Modify: `packages/shared/src/constants.ts`, `packages/backend/src/handlers/mobile.ts`
- Test: `packages/backend/src/handlers/__tests__/mobile-push.test.ts`

**Interfaces — Produces:** `MSG.PUSH_KEY_STATUS = "push-key:status"` → `PushKeyStatus`; `MSG.PUSH_KEY_SET = "push-key:set"` (`PushKeySetPayload`) → `PushKeyStatus`; `MSG.PUSH_KEY_REMOVE = "push-key:remove"` → `PushKeyStatus`; `MSG.PUSH_TEST = "push-key:test"` → `PushTestResponse`.

- [ ] Write the failing tests: each works from the desktop and is refused for a phone (by the policy guard and by `assertLocal`); set and remove call `client.keyChanged()`; no response contains the key; `PUSH_TEST` without a key fails with `Add a push key first`, without phones with `No phone is registered for notifications`.
- [ ] Check that no request logging prints payloads: `git grep -n "console\.\(log\|debug\)" -- packages/backend/src/ws packages/ui/src/lib`. If something does, leave these messages out of it and test that.
- [ ] Run. Expected: FAIL. Implement. Run again. Expected: PASS.
- [ ] Commit: `feat(backend): push key requests`.
