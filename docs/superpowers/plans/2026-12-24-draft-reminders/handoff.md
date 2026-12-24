# Handoff: unsent answers

**Next step:** Section 2. How to work: [chain.md](chain.md).

Read the plan index, then only your section, then the parts of the spec it covers. Go by names, not line numbers.

## Decisions

- The owner decided (2026-12-24): the text follows, not only a reminder; saved while typing; listed after a minute even if the chat was never left, on every device; question cards later.
- The owner chose Opus as reviewer for this work, not Codex.
- The spec was reviewed twice by Opus; the fixes after the second round were checked only with the plan. Plan, round one (Opus): 14 findings, 3 blockers, all taken. Round two: no blockers, 5 important ones, all taken; the reviewer saw no need for a third round.

## Facts

- `draftRevisionsBySession` tells an edit from an eviction: an edit raises it, an eviction removes it, a restore leaves it.
- Both apps send trimmed text, the draft isn't trimmed.
- The phone's `backendId` holds a connection number, so its session keys are new with each connection.
- SDK panes on desktop are mounted only while their tab is active.
- `sessionLifecycle.findChat` waits for the session queue, and closing a chat holds that queue: never await it from the draft queue.
- An uncertain steer is queued by the backend and answered with an error. A send cut off by a stop is queued only after its error.
- The phone's live-session filter hides interrupted chats from broadcasts.
- `edit` is already a Pen icon on desktop (Lucide's pencil); the phone's manifest lacks it.
- Known test failures and the sandbox recipe: `../2026-12-23-attention-screen/handoff.md`.

## Log

Add for each section: commits, what the next one needs to know, deviations from the plan.

### Section 1 (2026-12-24)

Commits: `9d85aa04` (1.1), `5a21b00b` (1.2), `7723f642` (1.3), `037ed6d2` (1.4), `09c2cbd3` and `1688b299` (fixes after the review by Opus). Typecheck and lint are clean. Backend and shared suites: 283 of 285 files pass in the last run; one test each in `file-watcher` and `wiki-index` failed under high load. Both files passed in the run before and in three of four repeats (`file-watcher` in all four); no watcher code was touched.

What Section 2 needs to know:

- Types: `packages/shared/src/types/chat-draft.ts`. Requests: `packages/backend/src/handlers/chat-draft.ts`.
- `sessionId`, `deviceId`, `saveId` and `draftId` must match `/^[A-Za-z0-9_-]{1,64}$/`. `tooLong` requires `text: ""`. `tooLong` and `left` are `true` or absent. Anything else is refused.
- The event comes before the answer, for saves and for sends. It also comes when the write to disk failed. A save is refused then, and the same `saveId` sent again writes the file; a send still succeeds.
- A send without an existing draft makes one: revision 1, `emptiedAt: 1`. A late first save (`base: null`) then gets `stale`.
- A closed chat answers `gone`. While a chat is closing, or when a task, project or Master file can't be read, a save is refused.
- Nothing is announced when a draft goes with its chat.
- A stop during a send answers with an error, but the draft is emptied when the message was kept in the queue: `messageId` tells.
- The merge rules in 02 changed after the review: a confirmed text over the limit is never cut (`confirmed`), and two devices that both hold a long text don't answer each other's saves (`keep`).

Deviations from the plan:

- `save` and `leave` take an optional access check, run right before the change; phones need it.
- `messageTaken`: the draft's leading white space is ignored when the sent text is compared; a message with only images takes nothing off another device's text; a `tooLong` text of another device stays, also when the sender knew that revision.
- A direct send whose driver never answers now ends when the chat is stopped (`SendCutOffError`). `isKept` says whether the message is in the queue.
- `stop()` repeats failed writes. Known limit: a crash after a failed write, with no later one, loses that change.
- A restore that is undone also deletes the draft.
- `sweep` does nothing while any file that lists chats can't be read.
