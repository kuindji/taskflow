# 1. Backend: category and route

Read the [index](../2026-12-27-notification-answers.md) first.

### Task 1.1: Mark answerable requests

**Files:**
- Modify: `packages/backend/src/services/sdk/sdk-session-manager.ts`, `packages/backend/src/services/push/push-notifier.ts`, `packages/backend/src/services/push/apns-client.ts`
- Test: `packages/backend/tests/services/push-notifier.test.ts`, `packages/backend/tests/services/apns-client.test.ts`, and the session manager test that covers `hasPendingRequest`

**Interfaces, produced:**
- `SdkSessionManager.isAnswerableByButton(sessionId: string, requestId: string): boolean`: the rule in the index, "Which requests get buttons". Move that "cut" check into one private helper that both use.
- `ApnsMessage.answerable?: boolean`. When true, `aps.category` is `"taskflow.request"`; otherwise the key is absent.
- `PushNotifierDeps.chats` also picks `isAnswerableByButton`. `sendTo` sets `answerable` when `about` has a `requestId` and the call is true.

- [ ] Write the failing tests:
  - APNs body: `answerable: true` gives `aps.category === "taskflow.request"`; without it `"category" in aps` is false.
  - Notifier: an answerable request sends `answerable: true`; one that isn't, an outcome and the test notification don't.
  - Manager: true for a command approval and for a plan; false for a question, a key request, a `permission` approval, an approval without `allow_once`, one whose detail is over the budget, an unknown ID, and a request that was answered.
- [ ] Run the three files; the new tests fail.
- [ ] Implement, run them again: all pass.
- [ ] Commit `feat(push): mark requests that can be answered from the notification (TSK-101)`.

### Task 1.2: Take the answer

**Files:**
- Modify: `packages/backend/src/api/routes/mobile-routes.ts`, `packages/backend/src/ws/mobile-policy.ts` (list and its comment), and where the route deps are built (`api/routes.ts`, `index.ts`) if the SDK manager isn't in them yet
- Test: `packages/backend/tests/api/mobile-answer-route.test.ts` (new, driving `ApiRouter.handle`), `packages/backend/src/ws/mobile-policy.test.ts`, `packages/backend/src/ws/auth.mobile.test.ts`

**Interfaces, produced:** `POST /api/mobile/requests/answer`, body `{ sessionId: string; requestId: string; decision: "allow_once" | "deny" }`, always `Cache-Control: no-store`:

| Status | When |
|---|---|
| 200 `{ ok: true }` | The answer was handed to the agent |
| 400 | Not that shape, or any other decision, such as `allow_session` |
| 401 | No valid pairing (the server's own check) |
| 403 | Any caller that isn't a paired phone, such as `sdk-agent` or `local` |
| 409 | Not answerable by button (`isAnswerableByButton`), or `respondRequest` refused: no longer open, chat closed, not visible to the phone. Body: a fixed text, not the internal error |

The handler checks `isAnswerableByButton`, then calls `respondRequest(sessionId, { requestId, decision }, { clientId: "push:<mobileSessionId>", principal: "mobile", mobileSessionId })`. Nothing on that path keeps state per `clientId`.

`respondRequest` today links the chat to the phone before it looks up the request, so a stale answer leaves a link, and unpairing that phone later revokes the chat's agent token. Change the order there: `assertMobileMutationSync`, look up the request, check that it isn't cut, then link and hand over, all in the same synchronous section, on the session that the check after the `await` returned.

- [ ] Write the failing tests: each row above (401 through the server's own auth tests, since `ApiRouter.handle` gets a caller that is already checked); an open question stays open and the driver isn't called; a stale answer, over the route and over the chat's own path, leaves no link (`getLinkedPhones`); two answers at the same time, one over each path, reach the agent once; `decision` and the context reach `respondRequest` unchanged; a second identical answer gives 409 and the driver was called once; the policy allows exactly `POST` on that path for `mobile`, not `GET`, not `mobile-public`.
- [ ] Run them; they fail.
- [ ] Implement; all pass. Then lint, typecheck, and the backend tests under `tests/api`, `src/ws` and `tests/services`, several at a time.
- [ ] Commit `feat(mobile): a paired phone can answer a request over HTTP (TSK-101)`.
