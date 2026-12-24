# Section 5: iPhone and iPad

In `packages/mobile/src`.

## Task 5.1: Card and rows

**Files:** Create `session/SecretRequestCard.tsx` and `session/SecretRequestRow.tsx`. Modify `lib/feed-rows.ts`, `session/ChatFeed.tsx`, `session/useSessionController.ts`, `session/SessionScreen.tsx`. Tests in `lib/feed-rows.test.ts` and a new `session/SecretRequestCard.test.tsx`.

**Produces:** feed rows `{ kind: "secret"; id: string; request: SdkSecretRequestItem }` and `{ kind: "secret-row"; id: string; label: string; text: string }`; controller action `answerSecret(requestId: string, reply: SecretRequestReply): Promise<void>` that rejects on failure.

- Open requests come from `openSecretRequests`, at the end of the feed where questions are, sorted with them by time, even if the item itself isn't loaded. Not in read-only chats. Row texts are the desktop's (4.3); share them through `@taskflow/session-ui/core` instead of repeating them.
- An alert's tap scrolls to the card: `requestToFocus` and `rowIndexForRequest` know secret requests, too.
- The same behaviour as the desktop card, the unconfirmed one included. Inputs use `Field` with `secureTextEntry`, `autoCapitalize="none"`, `autoCorrect={false}`, `textContentType="oneTimeCode"` (keeps iOS from offering to save a password) and `autoComplete="off"`. The reveal button switches `secureTextEntry`. The link opens in the browser.
- The feed is virtualized and drops rows that scroll away. Typed text is kept outside the row, in memory only, and cleared when the request is no longer open or the chat closes. It survives a lost connection, because switching to another app to copy the key causes one. It never goes to storage.
- Colours, radii and type sizes from the existing cards; icons only from the bundled Pen set. That set has no key, lock or eye, so reveal is a text button, `Show` / `Hide`.

- [ ] **Step 1: Failing tests.** Rows: open request at the end, not duplicated by its item, none in read-only, settled rows and `secret_answer` rows with the right text, an unconfirmed answer as a card, an unknown item kind is still ignored. Card: Save sends the exact reply once; failure keeps the text and shows the message; unmounting and mounting the row keeps the text, and so does a reconnect; settling clears it.
- [ ] **Step 2:** Implement, tests pass. **Step 3:** Commit `feat(mobile): answer an agent's key request from the phone`.

## Task 5.2: Look at it

- [ ] One simulator, iPhone first, then iPad, against a sandboxed backend (setup in `handoff.md`). Check: the card with one and with three fields, the software keyboard doesn't cover the input or the buttons, reveal, a failed save, Decline, the rows afterwards, dark and light. Shut the simulator down afterwards.
- [ ] Fix what is off and commit `fix(mobile): …`.
