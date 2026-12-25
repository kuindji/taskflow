# 4. Phone

**Files**
- Modify: `packages/mobile/src/lib/feed-rows.ts`, `src/session/UserTurn.tsx`, `src/session/QueuedRow.tsx`, `src/session/SessionContexts.ts`, `src/session/useSessionController.ts` (it builds `SessionActions`), `src/navigation/open-alert.ts`
- Create: `packages/mobile/src/session/MessageSender.tsx`
- Test: `feed-rows.test.ts`, new `MessageSender.test.tsx` (`ChatFeed.test.tsx` mocks `UserTurn` away), `useSessionController.test.tsx`; add `chatOpener` to the `SessionActions` fixtures in `RequestPanel.test.tsx` and `SecretRequestForm.test.tsx`

**Consumes:** `sender` on `SdkUserMessageItem` and `SdkQueuedPrompt`.

**Produces**

```ts
// UserRow, and the "queued" row
sender: SdkMessageSender | undefined;
// SessionActions
/** Opens another chat of this machine; null when it isn't open any more. */
chatOpener: (sessionId: string) => (() => void) | null;
```

- "from {label}" above the bubble in `mutedForeground`, `TYPE.caption`, one line. When the chat can be opened, the line is a button with a 44 pt touch area and the label "Open chat {label}".
- The bubble uses `theme.card` and `theme.border` instead of `userBubble`, and its text `theme.cardForeground` instead of `userBubbleForeground`.
- `sameUserRow` compares `sender` by its fields: the store makes new objects.
- `chatOpener` returns null for a read-only transcript, and when `findSessionContext` doesn't find the chat. Otherwise it opens the chat the way `open-alert.ts` opens an alert's: a screen on a narrow window, the sidebar's selection (`workspaceTarget.post`) on an iPad. `openSession` alone would put a full-screen chat over the iPad's split view. Reuse that function; don't copy it. If it can't be called as it is, move the shared part into a function both use.

- [ ] Write the failing tests: `feed-rows` passes `sender` on for a sent and a queued message; `sameUserRow` is false when only the sender differs and true for an equal copy; `UserTurn` and `QueuedRow` show "from Astra: iPad", and the press calls the opener; with a null opener there is no button; `chatOpener` is null when read-only or unknown, and takes the right way for a narrow and a regular width.
- [ ] Run each file on its own; expect failures. Implement; expect a pass.
- [ ] Typecheck, lint and format the changed files.
- [ ] Look at it on a simulator opened with `taskflow-cli sim open --ios`, against a sandbox backend: sent and queued, light and dark, and opening the sender's chat on an iPhone and an iPad. Check first what is running; close the simulator afterwards.
- [ ] Commit: `feat(mobile): messages from other agents show who wrote them (TSK-88)`
