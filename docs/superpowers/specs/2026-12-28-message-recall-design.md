# Bring back earlier messages from the empty input

Replaces the "Recent opening messages" list of TSK-104. Approved by the owner on 2026-12-28.

**Why.** The list shows up by itself in every new chat and looks heavy. The owner wants it only when
asked for, at any point in a chat, mostly to repeat short messages such as "Go ahead".

**Not in scope.** Terminal sessions, search in old messages, bringing back attachments.

## What is offered

- Before the chat's first message: opening messages of other chats, as chosen today (up to 5).
- After it: the owner's own messages in this chat, newest first, including those still queued.
  Messages from other agents and messages stored cut off are left out. Commands such as `/compact`
  are in.
- The same text appears once, at its latest position. Only the text comes back, not attachments.
- Only messages the chat has loaded. Nothing older is fetched.
- Nothing to offer: `↑` does what it does without this feature.

## Desktop: the reel

- Nothing shows until `↑` is pressed, without modifiers, in an empty input with no attachments, and
  not while a queued message is being edited. It works while the agent is running.
- `↑` puts the newest message straight into the input. Older ones stack above it inside the composer
  card. Each further `↑` rolls the nearest one down into the input; `↓` rolls back.
- `Enter` sends, with the same modifiers as typed text. Clicking a line brings that one in.
- Typing closes the reel and keeps the text. `Esc`, or `↓` past the newest, closes it and empties the
  input. That `Esc` does not interrupt a running turn; the next one does.
- Focus never leaves the input. The `/` menu stays closed while the reel is open.

Look: no heading, highlight or panel. One cut-off line per message, one step smaller than the input
(`text-xs` beside `text-sm`), starting at the input's text column. Up to 4 lines, at 85, 64, 48 and
34% opacity; a hovered line is at full opacity. The card shrinks as the oldest message gets near.

Motion: 260 ms, the composer's own ease-out curve, for the roll and the card's height. None with
reduced motion.

## Phone: the send button

- The card with opening messages is gone.
- With an empty input the send button is a muted outlined `↑`. Tapping it opens the list inside the
  input's own shape, which grows upward. **The input stays empty.**
- Tapping a message rolls it into the input and closes the list. The button is the orange send again.
  So "Go ahead" is three taps: open, choose, send.
- The list scrolls; about 3 lines show, newest at the bottom, fading with age but never below
  64%, so that older ones can be read when scrolled to.
- While the list is open the button points down and closes it. Tapping the chat or typing closes it too.
- The keyboard stays as it was: choosing a message doesn't open it.
- "Resume queue" keeps the button while the queue is paused. With nothing to offer, the button is
  dimmed as today.

## Approaches

Looks, compared by the owner in a live mockup on 2026-12-28:

- **A, reel (picked):** the input is the chosen row, so nothing else needs marking.
- B, the panel of the `/` menu: familiar, but shows the chosen message twice.
- C, small bubbles on the owner's side: can pass for real messages, and dims the chat.

Phone: the send button (picked), or a separate history button, which takes width from the input.
The owner turned down filling the input on the first tap: text is harder to clear on an iPhone.

## Left to the builder, with these calls made

- Drafts are synced between devices and listed under Attention. On desktop, text brought back with
  the arrows is not a draft until it is edited or sent, so browsing leaves no trace elsewhere. On the
  phone a tapped message becomes the draft, as it does today.
- A failed send keeps the text in the input, as for typed text.
- What to offer is worked out once, in `packages/session-ui`, for both apps, beside
  `use-chat-starters.ts`. The backend does not change.
- Screen readers: the desktop reel is a listbox controlled by the input, like the `/` menu; the phone
  button is named "Previous messages" or "Close previous messages" by its state.
