# Handoff: unsent answers

**Next step:** Section 5. How to work: [chain.md](chain.md).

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

### Section 3 (2026-12-24)

Commits: `c23949e6` (3.1), `f86ccef8` (3.2), `ae031873` (guard test), `f33e9aa0` and `8aae8f58` (fixes after two review rounds by Opus). The second round found nothing of weight; its two small findings are fixed in the last commit, which had no round of its own. All 189 test files of `packages/ui` passed, one process each, before those fixes; after them the tests of the files they touch, typecheck and lint were run again. `build:ui` is clean. The reviewer's random test (saves, sends, crashes, detaches) ran 15,000 sequences on `f33e9aa0` without lost or returned text.

What Sections 4 and 5 need to know:

- `core.ts` now also exports `parseSdkSessionKey` and `DraftSyncRecord`. `SdkSubmittedDraft` isn't exported yet.
- Leaving is kept when the app takes the sent text out of the draft or adds files that waited: while the send is open, or in the same moment as `endSubmit`. A take-out that comes later counts as typing. So `left` during an open send reaches the backend with what was typed on.
- A save that is repeated after a lost connection doesn't tell the leaving if its text is an older one; the save after it does.
- `restoreDrafts` leaves a chat alone whose message is still in the store.
- Storage rule worth copying on the phone: a save's id is stored before the save goes out. Without it, a text that arrived and was sent elsewhere comes back after a crash.
- On desktop `CopyButton` has `showLabel`, for the text button "Copy".

Deviations from the plan:

- There is no exported `chatLeft`. `draftChatShown(backendId, sessionId)` in `packages/ui/src/lib/draft-sync.ts` registers a shown chat; its returned function reports leaving in a zero-delay task if no other pane shows the chat. `pagehide` reports all shown chats.
- With an older backend the stored `sync` isn't null after an edit: the engine writes a record with `draftId: null`. It does no harm.
- Texts under the old prefix move to the new entry at start, not only at the first change.

Known limits:

- Storage that is completely full and a crash right after: a cleared or sent text can come back, because neither the change nor the note of the message could be written.
- Quitting the app stops the local backend before the window closes, so leaving isn't reported then. The one-minute rule lists the chat.

### Section 4 (2026-12-24)

Commits: `313666b3` (4.1), `8037780a` (4.2), `c405d97b`, `a7fc583e`, `33311a71` and `6ad8b772` (fixes after three review rounds by Opus). The third round found nothing of weight; its two small findings are fixed in the last commit, which had no round of its own. All 111 test files of mobile, mobile-core, scripts and the desktop files that use the shared code passed at `a7fc583e`, one process each, and so did the `session-ui` suite; after the later storage fixes the tests of the files they touch, the mobile typecheck and lint were run again. The reviewer's random test of the storage, with failing reads, writes and deletes, ran about 200,000 sequences on `33311a71` and showed only those two findings.

What Section 5 needs to know:

- The phone's entries are `taskflow.draft.<machineId>.<sessionId>` in AsyncStorage, its device id is `taskflow.draft-device`.
- The first load of a connection waits until the stored texts are in the store, so no chat shows an empty input first. If the storage can't be read (three tries), the chats work and sync, but nothing is stored until the next connection.
- The connection context has `chatShown` (returns the function that ends it), `chatLeft` and `flushDrafts`. A chat counts as left 500 ms after no view shows it, so that turning the device, which moves it between its own screen and the pane, isn't leaving. Going to the background counts at once.
- Nothing here was run in a simulator yet: Section 5 does that. Look at the pencil in the row (size 11) and at turning the iPad too.

Deviations from the plan:

- The connection controller has a new dependency, `forgetMachine(id)`: a removed machine takes its stored texts with it.
- `edit` is in the phone's list of plugin icons (Lucide's pencil, as on desktop), not in the BearingKind manifest.
- The rules for storing and for shown chats are shared with desktop: `stored-draft.ts` and `shown-chats.ts` in `packages/session-ui/src/store`.
- Fixed in the engine (Section 2): when both devices sent and one answer was lost, part of the sent message came back. Another device's text now waits until it is known whether the message arrived.

Known limits:

- When both devices edit the same confirmed text differently, both versions stay, so their common beginning is there twice. That is the merge rule ("otherwise both"). In the reviewer's random test, made of such edits, 1 to 1.5% of the sequences ended with repeated or returned words; none lost any.
- One such case goes against the spec's table: the phone types on, the Mac's edit arrives, and the Mac sends it before the phone's joined text is saved (about a second). The phone then keeps the sent beginning too ("Fix login and logout" instead of "and logout"), because the first merge replaces `confirmedText`. A fix would remember the own confirmed beginning in the record (`draft-merge.ts`).
- While an entry can't be read, later changes of that chat aren't stored until the next connection.
- If the app goes to the background within 500 ms after a chat was closed, the leaving may not be reported. The one-minute rule lists the chat.
