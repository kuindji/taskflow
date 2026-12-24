# Section 4: Desktop

In `packages/session-ui/src`. Run component tests one file at a time.

## Task 4.1: Store

**Files:** Modify `store/sdk-session-store.ts` and its tests.

**Produces:** `SdkSessionState.openSecretRequests: SdkSecretRequestItem[]`, oldest first; store action `answerSecretRequest(transport: SdkTransport, payload: SdkSessionAnswerSecretPayload): Promise<void>`.

The list comes from the snapshot (absent means empty) and follows every `item.upsert` of that kind, by `isOpenSecretRequest`. Nothing about an answer is kept in the store.

- [ ] **Step 1: Failing tests.** Snapshot with one, without the field (older backend), upsert pending → added once, upsert saved → removed, upsert `unconfirmed` → back in the list, a new snapshot replaces the list, loading older history that contains a pending item doesn't duplicate it.
- [ ] **Step 2:** Implement, tests pass. **Step 3:** Commit `feat(session-ui): track open key requests`.

## Task 4.2: Card

**Files:** Create `components/SdkSecretRequestCard.tsx` with a test. Modify `components/SdkSessionView.tsx`, `core.ts` and `index.ts` as needed.

**Produces:** `SdkSecretRequestCard({ request, onAnswer, onOpenUrl }: { request: SdkSecretRequestItem; onAnswer: (requestId: string, reply: SecretRequestReply) => Promise<void>; onOpenUrl: (url: string) => void })`.

- Placed in the pending-requests dock, after approvals and questions, keyed by request id. Hidden when `readOnly`.
- Layout as in the spec: label, "Agent access for 24h" (its tooltip: `Kept out of the chat, in a private file this agent's commands can read for 24 hours`), reason with the link's host, inputs, Decline and Save. Follow the look of `SdkPendingUserInputCard`; a single input is labelled by the title.
- Secret inputs are `type="password"` with a show/hide button, `autoComplete="off"`, `spellCheck={false}`, `data-1p-ignore`, `data-lpignore="true"`, `data-bwignore`. Port the reveal behaviour from t3code's `SecretRequestCard.tsx` (keeps focus and caret).
- Save is off until every required field, and at least one, has a value. Enter saves. While sending, the fields are emptied and disabled; a failure puts the values back and shows the error in the card.
- The link opens through `openExternalUrl`.
- An unconfirmed answer is the same card without inputs: `This may not have reached the agent.`, with Dismiss and Send again.

- [ ] **Step 1: Failing tests.** Masked by default, reveal works; Save disabled/enabled for required and optional fields; Save sends exactly `{ type: "save", values: { value: "…" } }`; two fast submits send once; a failure restores the text and shows the message; Decline sends `{ type: "decline" }`; an unconfirmed one sends `resend` and `dismiss`; typing in one card, then opening a second one and receiving chat updates keeps the text; two cards don't share text; the composer still sends while a card is open.
- [ ] **Step 2:** Implement, tests pass. **Step 3:** Commit `feat(session-ui): a card for an agent's key request`.

## Task 4.3: Rows

**Files:** Modify `components/SdkTimeline.tsx`, `timeline/segments.ts`; create `components/SdkSecretRequestRow.tsx`; tests in the existing files.

- A settled item is one quiet row: `<label> · Saved`, `· Declined` or `· Closed`. With `delivery: "queued"` it adds `, not sent to the agent yet`; in a read-only transcript an unconfirmed one adds `, may not have reached the agent`. A pending one shows nothing in a live chat, because the card is there, and `· Not answered` in a read-only transcript.
- A `secret_answer` item is the row `Your answer: <label> · Saved` or `· Declined`. It stands for the owner's message, like any sent message, and doesn't claim that it arrived. In `segments.ts` it starts a new part of the conversation, like a user message.
- The agent's own `request_secret` tool call stays an ordinary work-log entry.

- [ ] **Step 1: Failing tests** for each line. **Step 2:** Implement, tests pass.
- [ ] **Step 3:** Look at it in a browser against a sandboxed backend, light and dark, wide and at 380 px. **Step 4:** Commit `feat(session-ui): show how a key request ended`.
