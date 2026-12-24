# Section 5: verification

One sandboxed backend, desktop in headless Chrome and one iPhone simulator, as described in the [attention screen handoff](../2026-12-23-attention-screen/handoff.md). Then the iPad simulator for its own lines. Never the owner's real data, never bring an app to the front, one simulator at a time, shut down afterwards.

- [x] **Step 0: Two sends at almost the same moment** (found by the review of Section 2, in `chat-draft-service.ts`). The Mac's save "w101" makes revision 1; the Mac types on and sends "w101 w103", naming that save. Just before, a message from the phone is taken: it takes nothing out of the draft but raises the revision to 2. `isSentFrom` then fails, "w101" stays and is listed, although it was sent. Write the failing test first. Possible fix: compare with the revision that last changed the text.
- [x] **Before Step 1:** the UI in headless Chrome doesn't start the draft sync on its first connect. `WebSocketProvider` announces the backend there only after a reconnect, and its test pins that. Load the page, stop and start the sandbox backend once, wait for the reconnect, and only then create the test chats. The packaged app announces every connect.
- [x] **Step 1: Both apps together.** Each line must hold; write what you saw into the handoff.
  - Type on desktop, don't switch: after a minute the row is on both, with the pencil and the time.
  - Open the chat on the phone: the text is in the input. Finish and send it there: the input is empty and the row gone on both.
  - The same the other way round, going Home on the phone right after typing.
  - Typing again removes the row; switching tabs brings it back at once.
  - Phone offline (stop its port forward), both edit, reconnect: both texts are there on both.
  - Phone offline with nothing edited, send from desktop, reconnect: the phone's input is empty.
  - Kill the phone app right after Send: after a relaunch the text is neither listed nor in the input, and the chat has the message once.
  - Stop and start the backend: the chat is interrupted and listed; its text shows with Copy and Clear; after Resume it is in the input.
  - Close a chat with an unsent answer and restore it from history: no text on either.
  - A chat with a finished turn and an unsent answer says "your turn"; after opening and leaving it says "unsent answer".
  - iPad: the chat beside the Attention list behaves the same, and picking another chat counts as leaving. Turning it with text in the input keeps the text, and the chat isn't listed for it.
- [x] **Step 2: Older versions.** Both apps against a backend built from the commit before Section 1: typing, sending and relaunching work, no error shows, no row. The old UI build against the new backend: typing and sending work.
- [x] **Step 3: Whole suite.** Backend, shared, session-ui, mobile-core, ui and mobile (UI and mobile one process per file), `bun run typecheck`, `bun run lint`, `bun run build:ui`. Only failures named in the attention screen handoff may remain, and each must fail the same without these changes.
- [x] **Step 4: Final review** by a fresh Opus agent: the whole diff, the spec, the index. Fix confirmed findings with a failing test first; repeat until none of weight is left.
- [x] **Step 5:** Update the handoff and tell the owner what to try. Pushing, the version bump and TestFlight wait for the owner.
