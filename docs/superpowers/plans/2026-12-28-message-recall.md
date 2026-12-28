# Message Recall Implementation Plan

> **For agentic workers:** implemented natively in one session (superpowers:executing-plans), then one
> Codex review of the finished code. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `↑` in an empty input brings back earlier messages, on desktop and phone.

**Architecture:** One module in `session-ui` works out what to offer from the session store. The desktop
composer keeps the recalled text in its own state and hands it to the host only on edit or send. The
phone opens a list inside the capsule and writes the draft on a tap.

**Tech Stack:** React 19, Tailwind, React Native, zustand, `bun test`.

**Spec:** `docs/superpowers/specs/2026-12-28-message-recall-design.md`

## Global Constraints

- No backend change. No `as any`, no disabled lint rules, no unused exports.
- 260 ms, `cubic-bezier(0.22,1,0.36,1)`; nothing moves with reduced motion.
- Desktop opacities by distance: 0.85, 0.64, 0.48, 0.34.

## Review Focus

- A held `Esc` closes the reel and must not go on to interrupt the turn (Task 2).
- Another device writes a draft while the reel is open: that draft wins (Task 2).
- A failed send of a recalled message keeps its text in the input (Task 2).
- A recalled `/compact` must not open the `/` menu, whose keys would take the arrows (Tasks 2, 3).
- Switching chats on the phone with the list open must not show it in the next chat (Task 3).

### Task 1: What to offer

**Files:** create `packages/session-ui/src/store/recall.ts`, `recall.test.ts`; modify `core.ts`.

**Produces:**
- `recallableMessages(session: SdkSessionState | undefined, starters: string[] | undefined): string[]`,
  newest first, unique by trimmed text; the owner's messages, or `starters` when there are none.
- `hasOwnMessage(session: SdkSessionState | undefined): boolean`, stops at the first hit, as it runs on
  every store change.

- [ ] Tests: newest first with a repeat at its latest position; queued and optimistic prompts come
  before the transcript, by `createdAt`; messages with `sender`, `textTruncated` or blank text are left
  out; `/compact` is in; starters only without own messages; undefined session gives `[]`.
- [ ] See them fail, implement, see them pass, lint, commit.

### Task 2: Desktop reel

**Files:** create `packages/session-ui/src/components/SdkRecallReel.tsx`; modify `SdkComposer.tsx`,
`SdkSessionView.tsx`; test `SdkComposer.test.tsx`.

**Consumes:** `recallableMessages`. **Produces:** composer prop `getRecallable?: () => string[]` in place
of `starters`; it is asked on `↑`, so a streaming chat doesn't render the composer again.

- State `recall: { messages: string[]; index: number } | null`. The shown `text` is the recalled message
  while it is set. `updateText` ends it. `handleSend` first writes the recalled text to the host.
- A host text that turns non-empty ends the recall.
- The reel and the capsule share a wrapper without a gap, so a closed reel takes no space.
- Rows are `role="option"` in a `role="listbox"`; the row in the input is the selected one.

- [ ] Tests: nothing shows before `↑`; `↑` `Enter` sends the newest; `↑` `↑` `↓` ends on the newest;
  `↓` past it and `Esc` empty the input; `onValueChange` is not called while browsing, and is called with
  the edited text on typing; no opening with text, attachments, a queued edit, a modifier or nothing to
  offer; clicking a line brings it in; plus the four desktop lines of Review Focus.
- [ ] See them fail, implement, see them pass, lint, typecheck, commit.

### Task 3: Phone

**Files:** create `packages/mobile/src/session/RecallList.tsx`; modify `Composer.tsx`,
`SessionScreen.tsx`, `session-ui-store.ts`, `lib/session-ui-state.ts`; test `Composer.test.tsx`.

**Consumes:** `recallableMessages`, `hasOwnMessage`. **Produces:** `recallOpen: boolean` in
`SessionUiState` with `sessionUi.setRecallOpen(sessionKey, open)`, so a touch on the chat can close it.

- Inverted `FlatList`: newest at the bottom, only visible rows are mounted. As it scrolls, rows fade to
  0.64 and no further.
- [ ] Tests: no list until the button is tapped, and the input stays empty then; tapping a message fills
  the draft, closes the list, sends nothing and leaves the focus alone; the button closes an open list;
  typing closes it; a paused queue keeps "Resume queue"; nothing to offer leaves a disabled "Send"; plus
  the two phone lines of Review Focus.
- [ ] See them fail, implement, see them pass, lint, typecheck, commit.

### Task 4: Look at it and review

- [ ] Desktop in a headless browser on a sandboxed backend, phone in a simulator: alignment with the
  input's text, a long message, a light theme, reduced motion.
- [ ] One Codex review of the diff; fix what is confirmed.
