# Handoff: unsent answers

**Next step:** Section 3. How to work: [chain.md](chain.md).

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

### Section 2 (2026-12-24)

Commits: `87dcfd7d` (2.1), `ef1732b9` (2.2), `404e5a1c` and `f393b3a3` (fixes after two review rounds by Opus; the last fix is the one the reviewer had tried in a copy, so there was no third round). Tests of `session-ui` and `mobile/src/lib`, typecheck and lint are clean. `ChatList.test.tsx` fails when all mobile tests run in one process and passes on its own.

What Sections 3 and 4 need to know:

- `createDraftSync` and `DraftSync` come from `@taskflow/session-ui/core`. `DraftSyncRecord`, `SdkSubmittedDraft` and `parseSdkSessionKey` aren't exported there yet: add what you use.
- `disconnected` must be called when the connection is lost: it stops the repeats and tells the engine that open saves are lost. `connected` does it for the connection before.
- The engine takes a chat whose `draftSyncBySession` entry goes as evicted. Only `evictSessions` may remove one.
- Eviction drops the record too. `evictKeepingDrafts` has to pass `syncs` to `restoreDrafts`, or the text is saved again as one from before the sync (`left: true`, no base).
- On `gone` and when another device empties the text, the engine sets the draft to "" through `applyRemoteDraft`, which raises `draftRevisionsBySession`.
- A sent text is taken out by the app before or right after `endSubmit(…, "taken")`; the engine looks at it in a zero-delay task.
- `onArrived` runs before the text is taken out and before `endSubmit`. It must not change the draft itself.
- `left` may be called at any time, also without a connection or without a text.

Deviations from the plan:

- A list or a save that fails on a live connection (a timeout) is followed by a new list after 10 seconds. The plan waited for the next connection.
- A text that a merge put below this device's own goes when the other device sends, clears or changes it before the merged text is saved.
- "The owner left" is sent again when its save was stale, refused or lost, unless the owner typed on.
- A long text that a list doesn't show any more stays on its device.

Open, in the backend (Section 1): see Step 0 of Section 5.

Known limit: Send pressed again with more words before it is known whether the first message arrived, and the second one fails: the first words stay in the input. The store holds one `submitted` message per chat, as before.
