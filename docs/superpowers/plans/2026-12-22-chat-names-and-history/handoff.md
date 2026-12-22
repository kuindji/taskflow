# Handoff

## Status

- Spec approved by the owner on 2026-12-22.
- Plan written 2026-12-22, base `e8c63d42`. Sol reviewed it four times (15, 7, 4, 2 findings). All fixed or, where the plan says so, accepted. The fixes for the last two (repair uses `returnTranscript`; a look needs the launch lock) were not reviewed again: include them in the reviews of 1a and 2.
- **Section 1a (tasks 1.1–1.3): done 2026-12-22.** Commits `4867bcba` types, `108364b9` store, `229fbd78` start-up repair, and the review fixes `27da8443`, `a238030d`, `1f587aa1`, `927cf36b`, `4402dd93`, `adc82951`, `41eb5bb9`, `9ac61bc2`. Nothing closes into history yet, and nothing expires.
- 1a was reviewed eight times, the ceiling. Every P1 and P2 is fixed or accepted (below). The last fix, `9ac61bc2`, was not reviewed again: include it in the review of 1b.
- Sections 1b–5: not started.
- Plan approved by the owner on 2026-12-22: Claude implements, Sol reviews, chained Taskflow sessions. See `chain.md`.

**Stopped here for the owner:** the review ceiling of `chain.md`. Nothing else blocks 1b.

**Next step:** Section 1b (tasks 1.4–1.6). Then 2, 3, 4, 5.

Update this file at the end of each section: what is done, commit hashes, anything that differs from the plan.

## What 1a left for 1b

- `closed-chat-policy.ts`: `belongsInHistory(ref, owner, { store, taskStore })` is the "keep or delete" rule of 1.4, except for the launch's `sent` flag: pass `{ ...ref, messaged: true }` when it is set. `closedChatEntry(ref, owner)` builds the entry and strips `closedAt`, `restoreError` and `flow`; put the values you pass in on the ref first.
- `settleOpenChat({ store, taskStore }, entry, owner)` in `closed-chat-repair.ts` ends a half-finished move in favour of the open list. `resumeSession` already calls it, in its queued step, when an open chat still has an entry. `reserveResume` keeps that, so in a restore it does the `forget` itself; a failing `forget` is only logged.
- `SessionLifecycleDeps.closedChats` exists and `index.ts` passes it. In tests: `createSdkSessionHarness(prefix, { history: true })`, which returns `closedChats`.
- An open chat can still have an entry, when a repair or a `forget` failed. Closing it must then keep it (`belongsInHistory` says so). Where closing deletes a chat instead, always call `store.remove(id)` too: it is a no-op without an entry, and otherwise clears one that a failed `forget` left on disk.
- When `put` worked but removing the ref from its owner fails, read the owner again and, only if it still lists the chat, call `settleOpenChat`. An error alone proves nothing: the write may have worked (a lock that can't be removed throws after it), and settling a chat nobody lists loses it. Without the rollback the chat is open and in history until the next start. A restore that finds the ref open while an entry is still there settles it too, before it answers.
- `returnTranscript(sessionId, owner?)`: `owner` is where the chat is open now, and becomes the entry's owner.
- `put` throws without leaving an entry; the transcript is then still in `session-logs`. It doesn't delete the PTY log.
- The orphan sweep now skips what belongs to a task file it can't parse, and does nothing while `projects.json` can't be parsed. `TaskStore.readTaskRecord` (private) tells absent from unreadable: use it for `ownerRecordState`.
- `store.remove` deletes the entry first, then the transcript and media; `init` clears what a crash left without an entry.
- `hasPriorSdkTurns` moved to `services/sdk/prior-turns.ts`.
- Still to test in 1.4, moved from 1.3 because it needs `purgeClosedChats`: an entry of a task with a deletion mark and no task file is removed with its transcript and media.

Added to the plan's interface: `ClosedChatStore.sessionIds()` (also names unreadable entries, so the sweep spares their media), a `fileOperations` dependency for tests, `TaskStore.discardSdkTranscript` and `reclaimSdkTranscript`. `FileOperations.writeFile` takes bytes: a crash can leave a torn character that a text copy would change.

Accepted, from the reviews: a crash during an in-place write of a shared task file (Dropbox) can lose the refs in it, as with any task edit today. A failed `forget`, then a move, then deleting the new task from another instance while this one is off, brings a row back under the old task. Media whose deletion failed waits for the start-up sweep.

Rare combinations the last review named and nobody fixed: two archived tasks list one chat and repair crashes after storing it (it may go to the other task); an unarchive elsewhere that holds the task lock past its timeout; a filesystem that reports an error for a rename that worked.

Changed outside history: `unarchiveTask` keeps an active record that is already there and only removes the archived one.

## Facts

- `session-logs`, `sdk-media` and `sessions` are per instance (`config.ts`), but `tasks/` and `projects.json` are shared between instances. A `SessionRef` belongs to its `instance`.
- `ptyManager.close` forgets the session at once; the process exit, and so `onExit`, comes later.
- `TrayStateTracker` turns any terminal output into `working`, start-up output included.
- The SDK Claude driver rejects at start when the conversation is gone ("No conversation found with session ID"). The CLI starts, prints it and exits.
- `MSG.SESSION_RENAME` exists on every client and already persists the label.
- Hooks reference: https://code.claude.com/docs/en/hooks. `SessionStart` takes only command and MCP-tool hooks; its `source` is `startup`, `resume`, `clear`, `compact` or `fork`. Stdout of both hooks goes into Claude's context.
- The owner mostly uses Claude in SDK mode.
- Sandboxed dev backend: `TASKFLOW_CONFIG_DIR` + `TASKFLOW_PORT_FILE`, `packages/mobile/scripts/dev-seed.ts`, `dev-pair.ts` + `simctl openurl`. A bare `TASKFLOW_DEV` shares the owner's real data.
- Desktop UI in a browser: `VITE_BACKEND_TOKEN` (line 2 of the port file) and `TASKFLOW_UI_ORIGINS=http://localhost:<port>` on the backend. Register dev servers with `taskflow-cli devserver add`.
- Lint in this worktree: `.oxlintrc.json` ignores `**/.worktrees/`, so plain `oxlint` checks nothing here. Lint with a copy of the config without that line, and don't commit the copy.
- Backend checks: `bash docs/superpowers/plans/2026-12-22-chat-names-and-history/run-backend-tests.sh`, about a minute. `startFlow > pauses and marks the action failed` fails on `d387d842` too: the test doesn't await its rejection. The watcher tests (`wiki-index`, `file-watcher`) and `platform.test.ts` sometimes fail on timing, `wiki-index` even alone: run them again before looking for a cause.
- `mock.module` leaks between test files: run React component tests one file at a time.
- Never bring an app to the front while testing. One simulator at a time; shut it down after.

## Tell the owner at the end

- Chats open when this ships keep their names.
- Two terminal chats of one agent in one folder, both messaged before either is identified, can't be restored (not Claude, Pi or SDK).
- Terminal Claude waits up to 2 seconds per message for the report hook; normally not noticeable.
- iPad in a narrow Split View reaches Chats as on iPhone.
- A terminal restore that fails within 10 seconds goes back to history with the reason.

## Log
