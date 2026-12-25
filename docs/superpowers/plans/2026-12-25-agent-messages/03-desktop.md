# 3. Desktop

**Files**
- Create: `packages/session-ui/src/components/MessageSender.tsx`
- Modify: `packages/session-ui/src/types.ts`, `components/SdkTimeline.tsx`, `components/SdkQueuedPrompts.tsx`, `components/SdkSessionView.tsx`, `store/lost-answer.ts`
- Modify: `packages/ui/src/components/workspace/SdkSessionPane.tsx`, `packages/ui/src/lib/open-session.ts`
- Test: `SdkTimeline.test.tsx` and `SdkQueuedPrompts.test.tsx` in `session-ui`, `lost-answer.test.ts`, and a test for `openSessionById`

**Consumes:** `sender?: SdkMessageSender` on `SdkUserMessageItem` and `SdkQueuedPrompt`.

**Produces**

```ts
// SdkSessionHostCallbacks
/** Opens another chat of this machine; null when it isn't open any more. Absent: names are plain text. */
chatOpener?: (sessionId: string) => (() => void) | null;

// open-session.ts
/** Finds the open tab's owner among tasks, projects and the Master workspace. */
function sessionOwner(backendId: string, sessionId: string): SessionOwnerRef | null;
```

## Task 1: the sender on a message

```
                    from Astra: fix iPad layout  ↗
        ┌────────────────────────────────────────┐
        │ I need the iPad for about 10 min. Tell │
        └────────────────────────────────────────┘
```

- "from {label}" above the bubble, small and muted, cut with an ellipsis at the bubble's width. A button with `aria-label="Open chat {label}"` when `chatOpener(sessionId)` gives a function; plain text otherwise. Ask on render and again on click, because the chat may have closed since.
- The bubble uses `border-border` and `bg-card` instead of the message fill and border variables. Shape and side stay.
- The queued row gets the same line. Edit, remove, move and "Send now" work as before.
- Chat text sizes follow the chat font: only `text-xs`/`text-sm`, no fixed pixel sizes.
- `isSaidAfter` in `lost-answer.ts` skips items with a `sender`: an agent's equal text doesn't prove that the owner's message arrived.

- [ ] Write the failing tests: an item with `sender` shows "from Astra: iPad" and not the owner's fill; without `sender` nothing changes; the button calls the opener; with a null opener there is no button; a queued row shows the sender; `isSaidAfter` is false when only an agent's message matches.
- [ ] Run the three files, each on its own, in parallel; expect failures. Implement; expect a pass.
- [ ] In `SdkSessionPane`, pass `chatOpener` built on `sessionOwner` and the existing `openSession(backendId, owner, sessionId)`. Test `sessionOwner` for a task, a project, the Master workspace and an unknown ID.
- [ ] Commit: `feat(chat): messages from other agents show who wrote them (TSK-88)`

## Task 2: look at it

- [ ] A throwaway Vite page that renders `SdkSessionView` with a fake transport (the subscribe answer must be `{ kind: "snapshot", snapshot }`). Look at: a message from an agent between two of the owner's, a long name, a queued one, chat font 18, light and dark. Use a tab from `taskflow-cli browser open`. Delete the page afterwards.
- [ ] Typecheck, lint and format the changed files.
