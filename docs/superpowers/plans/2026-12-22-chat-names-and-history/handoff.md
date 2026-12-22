# Handoff

## Status

- Spec approved by the owner on 2026-12-22.
- Plan written 2026-12-22, base `e8c63d42`. Sol reviewed it four times (15, 7, 4, 2 findings). All fixed or, where the plan says so, accepted. The fixes for the last two (repair uses `returnTranscript`; a look needs the launch lock) were not reviewed again: include them in the reviews of 1a and 2.
- **Section 1a (tasks 1.1–1.3): done 2026-12-22.** Commits `4867bcba` types, `108364b9` store, `229fbd78` start-up repair, and the review fixes `27da8443`, `a238030d`, `1f587aa1`, `927cf36b`, `4402dd93`, `adc82951`, `41eb5bb9`, `9ac61bc2`. Nothing closes into history yet, and nothing expires.
- 1a was reviewed eight times, the ceiling. Every P1 and P2 is fixed or accepted (below). The last fix, `9ac61bc2`, was not reviewed again: include it in the review of 1b. The owner said to go on with 1b (2026-12-22).
- **Section 1b (tasks 1.4–1.6): done 2026-12-22.** Commits `a651c931` close, `9f2db52f` restore, `49100f5b` requests, and the review fixes `e69eb1ab`, `1c1b02c6`, `0f0b89f7`, `406f1f4f`, `b7d07bd7`, `b9d60585`, `0be0acf2`, `788ac544`. The backend part of history works; nothing in the UI uses it yet.
- 1b was reviewed eight times (7, 6, 5, 4, 2, 2, 3, 2 findings), the ceiling. Every P1 and P2 is fixed or accepted (below). The last fix, `788ac544`, was not reviewed again: include it in the review of 2. The owner said to go on with 2 (2026-12-22).
- **Section 2 (tasks 2.1–2.4): done 2026-12-22.** Commits `c416647a` late id search, `ac1db618` Claude hook, `f8521272` first message, `3ffa4e5a` names, and the review fixes `0616639d`, `a9ffdddc`, `e7694083`, `3154068a`, `c202c692`, `1faea6d5`, `aa79c86b`, `3935302c`, `5a4ba816`, `88884eb8`. Chats get names; nothing in the UI changed.
- 2 was reviewed eight times (9, 7, 7, 6, 5, 5, 5, 3 findings), the ceiling. Every P1 and P2 is fixed or accepted (below). The last fix, `88884eb8`, was not reviewed again: include it in the review of 3. The owner said to go on with 3 (2026-12-22).
- Sections 3–5: not started.
- Plan approved by the owner on 2026-12-22: Claude implements, Sol reviews, chained Taskflow sessions. See `chain.md`.

**Next step:** Section 3. Then 4, 5.

Update this file at the end of each section: what is done, commit hashes, anything that differs from the plan.

## What section 1 left for the next ones

In `session-lifecycle.ts` unless said otherwise:

- `retireQueued(id, owner?, failedRestore?)` is the one way a session leaves its owner: into history, or deleted when `belongsInHistory` (`closed-chat-policy.ts`) says no. The caller holds the session's queue and no owner lock.
- `resumeSession` = `reserveResume` (in the queue) + `launchReserved`. Resume and restore both go through `runOnceClosed`, which waits up to 5 seconds for a close that is still running and checks again in the queue.
- `restoreClosedChat(id, { cols, rows, callerCtx })` and `deleteClosedChat(id, callerCtx)`; requests in `handlers/closed-chat.ts`.
- `nativeConversationExists(type, id, { homeDir })` in `native-session-discovery.ts`: `false` only when certainly gone. Section 2.3 looks in the same folders, so share the lookups. A Codex rollout is found by the id **inside** the file name: 265 of the 1,500 newest threads have no file at their recorded `.jsonl` path, all of them have another file with the id.
- `messaged` on a CLI ref: false until Enter is sent (`noteSessionInput`), then true. Refs from before the field have none and count as messaged.
- `assertMobileChatAccess` is the check for a phone that acts on one chat.
- An open chat can still have an entry in history, when a repair or a `forget` failed. `settleOpenChat` (`closed-chat-repair.ts`) ends that in favour of the open list.
- Tests: `createSdkSessionHarness(prefix, { history: true })` returns `closedChats`; `FakePtyManager` has `spawns`, `holdExits`, `exit(id, code)`, `releaseExits()`. Agent homes are never read: `nativeConversationExists` is a harness option.

Different from the plan:

- `withProjectRemoval` has no `chats` option, it always deletes. `withTaskCascadeRemoval` requires `{ chats: "keep" | "delete" }`.
- The launch token is the `CliLaunch` object in `cliLaunches`. A failed restore is recognised by `resumeSession.closedAt`, not by a separate map.
- `PtyManager`: `onExit(code, closed)`, where `closed` says that `close()` was called; `isExiting(id)` instead of `whenExited`.
- `reserveResume` doesn't settle a leftover entry, `resumeSession` does so before it: a restore needs the entry when the reservation fails.
- Closing a CLI chat while it resumes cancels the launch before it spawns.
- Deleting an owner first moves its chats into history while its agents stop, and deletes them once the owner's record is gone. If the deletion fails, nothing is lost.
- A stopped chat whose task can't be read gives an error, and nothing is deleted.

Changed outside history: `unarchiveTask` keeps an active record that is already there, and refuses while it can't be read. `deleteTask` also takes the archived copy an interrupted unarchive left; `deleteArchived` refuses when the task is active. Removing a project deletes its own chats last. An archive or a deletion waits up to a second for task files that another instance is writing.

Accepted, from the reviews: a crash during an in-place write of a shared task file (Dropbox) can lose the refs in it, as with any task edit today. A failed `forget`, then a move, then deleting the new task from another instance while this one is off, brings a row back under the old task. Media whose deletion failed waits for the start-up sweep.

Rare combinations the last review named and nobody fixed: two archived tasks list one chat and repair crashes after storing it (it may go to the other task); an unarchive elsewhere that holds the task lock past its timeout; a filesystem that reports an error for a rename that worked.

Accepted in 1b:

- The reason of a failed restore can hold a folder path or the agent's own error text. The plan sets both, and the task list already sends every client the refs.
- When another instance archives and unarchives the task in the middle of a failing restore, the chat is on both lists until the next resume, close or start.
- When a task file stays unreadable for more than a second while its SDK chat is closed, the chat is hidden until the next start.
- A phone's request that already waits in a queue still runs when Mobile Access is switched off; unpairing stops it.
- A first prompt typed into an unused terminal chat in the instant another client closes it is lost with the chat.

## What section 2 left for the next ones

- `SessionRef.labelSource`: `default`, `generated` or `fixed`; absent counts as `fixed`. `renameSession` sets `fixed`. The clients need nothing for names: a generated one arrives as `TASK_UPDATED`, `PROJECT_UPDATED` or, for a closed chat, `CLOSED_CHATS_CHANGED`. A client must send `label` on create only when the user gave one.
- `chat-namer.ts` names a chat: `noteMessage(id, text)` for a message somebody sent, `nameFromAgentFiles(id)` for a terminal chat nobody reports about. `applyGeneratedLabel` in the lifecycle stores the name if the label is still the default one.
- `builtin:chat-name` is the fifth built-in action, so Settings and the TUI list it without a change.
- `conversation-finder.ts` finds the conversation of a terminal chat after its first message, and claims none when another chat could have written it. `findNativeSessionId`, `findConversationFile` and the launch lock are in `native-session-discovery.ts`.
- Claude terminal chats report their conversation through `taskflow-cli session report-conversation` (a hook in `--settings`), so `/clear` and `/resume` are followed. `TASKFLOW_LAUNCH_ID` tells an old process from the current one.
- `readFirstNativeMessage(type, id, { homeDir })` in `first-message.ts` reads the first message from an agent's own files.
- Writing or undoing a resume goes through `replaceResumedRef`, which keeps a name and a conversation that changed while the agent was starting.
- Tests: harness options `nativeSessionDiscovery`, `generateChatName`, `readFirstNativeMessage`; `namingSettled()` waits for names.

Different from the plan:

- Kimi writes its conversation at launch, not after the first message, so it is searched for at launch without a prompt too.
- `readFirstNativeMessage` takes no `cwd`. The agents' files in its tests are built in the test, not kept as fixtures.
- A chat that resumes with its default name gets one from its first message: a restart may have cut off the first attempt.

What the agents do (checked 2026-12-22 with the installed versions):

- Claude 2.1.355 runs hooks from `--settings` in addition to the user's own. The session id changes after `/clear`; `/resume` reports the resumed one with source `resume`.
- Codex 0.179.0, OpenCode 2.0.29 and Antigravity 1.6.2 write their conversation at the first message, Kimi 0.29.2 at launch. Pi had a file after its first message although the reply failed.
- `opencode session list` lists only the project of the folder it runs in. OpenCode 2 keeps chats in `session_v2` and `session_message`.
- Codex writes `exec` runs, SDK chats and subagents into the same folders; `session_meta.payload.source` tells them apart. Older rollouts are compressed (`.zst`), and no first message is read from those.
- Antigravity's conversations are binary; the typed text is in its `history.jsonl`.
- Kimi's login on this Mac has expired and Pi has no API key for its provider. Section 5 needs both signed in.

Accepted in 2:

- A second backend in the same folder at the same moment can still cause a wrong or missing conversation: its scheduled runs, a chat whose task was just archived, an SDK chat before its ref is published, a Mac that slept while a launch held the lock.
- `terminal-input.ts` sees keys, not the agent's screen. When unsure it says "may have left the conversation", and other tabs in that folder then get no id. It misses a `/new` recalled with the up arrow, and key bindings or commands the user made.
- A terminal tab that gets its first Enter and closes in the milliseconds while OpenCode creates an SDK conversation.
- Two renames from another backend within the milliseconds of a move, the second back to the old name; a rename during another backend's move can answer "not found" and works when repeated.
- Creating or unarchiving a task in the moment its project is removed; a task file unreadable for more than a second during that.
- Two accounts whose homes are one folder through a symlink; an agent that sets its own status to `attention`; Kimi instructions that contain Taskflow's own separator.
- The shell version of the hook has no limit of its own while stdin stays open; the hook's 5 seconds cover it.
- An older Taskflow build on the same config folder overwrites `taskflow-cli`, and the hook stops working until both are current.

**For section 3:** `renameTab` in `packages/ui/src/stores/session-store.ts` sends `SESSION_RENAME` only when the text changed. Send it for agent tabs even when it didn't: a user who confirms "Claude" as the name means to keep it.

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
- Backend checks: `bash docs/superpowers/plans/2026-12-22-chat-names-and-history/run-backend-tests.sh`, about a minute. `startFlow > pauses and marks the action failed` fails on `d387d842` too: the test doesn't await its rejection. The watcher tests (`wiki-index`, `file-watcher`) and `platform.test.ts` sometimes fail on timing, `wiki-index` even alone: run them again before looking for a cause. The same goes, under load, for `session-sdk.test.ts` (one test waits a fixed 15 ms), `sdk-session-manager.test.ts` and the ACP test with 3,000 diffs (a 250 ms limit). `stdio-bridge.test.ts` passes only from the repo root.
- When every new shell is slow (a stale `~/.pyenv/shims/.pyenv-shim` makes each one wait 60 seconds), the first session a test file starts times out: the backend asks a login shell for its PATH. Run the tests with `ZDOTDIR` set to an empty folder.
- `mock.module` leaks between test files: run React component tests one file at a time.
- Never bring an app to the front while testing. One simulator at a time; shut it down after.

## Tell the owner at the end

- Chats open when this ships keep their names.
- Two terminal chats of one agent in one folder, both messaged before either is identified, can't be restored (not Claude, Pi or SDK).
- Terminal Claude waits up to 2 seconds per message for the report hook; normally not noticeable.
- iPad in a narrow Split View reaches Chats as on iPhone.
- A terminal restore that fails within 10 seconds goes back to history with the reason.

## Log
