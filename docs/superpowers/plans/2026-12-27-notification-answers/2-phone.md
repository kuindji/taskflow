# 2. Phone: answering natively

Read the [index](../2026-12-27-notification-answers.md) first. The route is in [section 1](1-backend.md), Task 1.2.

### Task 2.1: The Keychain item, readable while locked

**Files:** Modify `packages/mobile/src/native/secure-store.ts`.

- [ ] Use `SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY`. After a successful read in `loadSavedMachines`, write the same raw string back once per app start: an update of the item is what applies the new accessibility. A failed write only warns; it must not fail the load. Nothing else saves before the load is done, so it can't overwrite a newer list.
- [ ] Say in the comment why: the notification's buttons work on a locked phone.
- [ ] Commit with 2.2.

### Task 2.2: The native module

**Files:**
- Create: `packages/mobile/modules/taskflow-push-answer/expo-module.config.json` (`appDelegateSubscribers: ["TaskflowPushAnswerSubscriber"]`), `ios/TaskflowPushAnswer.podspec` (as `taskflow-background-grace`, plus `s.dependency 'ExpoNotifications'`), `ios/TaskflowPushAnswerSubscriber.swift`, `ios/PushAnswerSender.swift`
- Modify: `packages/mobile/src/lib/push-data.ts`
- Test: `packages/mobile/src/lib/push-data.test.ts`

**Subscriber**, in `application(_:didFinishLaunchingWithOptions:)`:
- Registers the category `taskflow.request` with `taskflow.approve` ("Approve", no options) and `taskflow.deny` ("Deny", `.destructive`). No `.foreground` and no `.authenticationRequired`.
- Adds itself to `NotificationCenterManager.shared` as a `NotificationDelegate`. `didReceive(_ response:completionHandler:)` returns true for these two actions and false for everything else, so taps still reach JS. It never calls the completion handler, because the manager does.
- Begins a background task before returning, and ends it when the sender is done or on expiry.

**Sender:**
- Reads `device`, `sessionId`, `requestId` from `userInfo["taskflowAnswer"]`, else `userInfo["taskflow"]`.
- Reads the Keychain item with `SecItemCopyMatching` (service `app:no-auth`, account and generic = the key's bytes). The machine is the one whose token's part before the first dot equals `device`.
- Posts to `<origin>/api/mobile/requests/answer` with `Authorization: Bearer <token>`, on an ephemeral session that refuses redirects.
- Until 20 s have passed, it tries again every 2 s after a connection error (host not found, can't connect, connection lost, offline, DNS, timed out), because Tailscale may still be waking up. An HTTP answer is final. The 20 s cover everything: each request gets at most 8 s, or the time left, so a first try that stalls while Tailscale wakes up is repeated, and what still runs at the end is cancelled. That leaves about 10 s of background time for the notification below. If the background task expires first, the expiry handler cancels, posts the "Couldn't reach" notification and then ends the task.
- One press posts at most one notification.
- 200: nothing to show; iOS has already removed the notification.
- Anything else posts one local notification with ID `taskflow-answer-<sessionId>`, thread `sessionId`, and `userInfo` `{ taskflow: { device, sessionId } }`. `taskflow` has no `requestId`, or the open app would drop it as already shown.

| Case | Text | Buttons again |
|---|---|---|
| 409 | `This request is no longer waiting for an answer.` | no |
| No connection, timeout, 5xx | `Couldn't reach <label>. Your answer may not have arrived.` | yes: category `taskflow.request`, original data in `taskflowAnswer` |
| Keychain item not readable (`errSecInteractionNotAllowed`) | `Open Taskflow once, then the buttons work on the locked screen.` | no |
| 401, no such machine, no token | `This device is no longer paired. Open Taskflow to pair it again.` | no |
| Any other status | `Taskflow didn't accept the answer. Open the chat to answer.` | no |

- [ ] Write the failing test: `parsePushData` reads `request.content.data.taskflow` when the trigger has no payload (a local notification), and still prefers the trigger's payload.
- [ ] Implement `parsePushData`, then the module. Run the `push-data`, `shown-alerts` and `push-open` tests, lint and typecheck.
- [ ] Build for the simulator. Check what runs on this Mac first, and use a simulator of your own.
- [ ] On the simulator, with a stub server on `localhost` that logs method, path and body, and a machine saved for it: send `xcrun simctl push` with the category and press the buttons. Check: Approve and Deny each arrive once with the right body, with the app open, in the background and terminated; 409, 500, 401, a stopped server and one that accepts the request and never answers each give their row above; pressing Approve on the "Couldn't reach" one answers; tapping that notification opens the chat.
- [ ] Commit `feat(mobile): answer a request from its notification (TSK-101)`.

### Task 2.3: Check on the iPhone

A simulator doesn't lock its Keychain, so only a real phone proves this. It needs the new build on the phone and the new backend on the Mac.

- [ ] Install over the previous build, with its pairing kept, and open Taskflow once.
- [ ] Phone locked, app closed: Approve a command, Deny a command, Approve a plan.
- [ ] Locked with Tailscale off: the "Couldn't reach" notification comes.
- [ ] Apple Watch: Approve from the mirrored notification.
