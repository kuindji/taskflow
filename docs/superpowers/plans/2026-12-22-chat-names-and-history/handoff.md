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
- **Section 3 (tasks 3.1–3.3): done 2026-12-23.** Commits `478fe1d7`, `95dc8b18` tab names, `d8054271` Chats panel, `bb99d657` Reopen Closed Chat, `5e9e53d9`, `8ccd1021` activation, and the review fixes `d7258bd3`, `0ff53cfc`, `3fb0b553`, `d6121d7c`, `75214324`, `c4dea931`, `b625c7a0`, `1ad4ef2d`, `e8be50cd`, `1dae8a40`. History works on the desktop.
- 3 was reviewed eight times (3, 4, 4, 3, 3, 3, 3, 3 findings), the ceiling. Every P1 and P2 is fixed or accepted (below). The last fix, `1dae8a40`, was not reviewed again: include it in the review of 4. The owner said to go on with 4 (2026-12-23).
- **Section 4 (tasks 4.1–4.3): done 2026-12-23.** Commits `b408c9b9` merge of `main` (`64b2a0ba`), `fdc1e583` closed chat list, `71213229` iPad panel, `4ac45838` swipe, screen and menu, `1ef9adcf` and `249bb608` icon, and the review fixes `3a90a5c6`, `a9550ab1`, `7e42be78`, `c581ff96`, `57c75872`, `309c30a5`, `8766c48c`, `c242ecdb`. History works on iPhone and iPad.
- 4 was reviewed five times (8, 4, 2, 3, 2 findings), section 3's last fix and the merge included. Every P1 and P2 is fixed or accepted (below), and nothing is left unreviewed.
- **Section 5: done 2026-12-23**, except that Kimi and Pi could not answer (not signed in). Fixes `a137dffb` deleted OpenCode and Antigravity chats, `e4a2a771` close and Shift+Enter, `ccb50037` phone, `1200ca23` TUI text. TSK-29 is in review.
- The whole branch was reviewed in two halves (4 and 3 findings), then the fixes (4 findings). Everything is fixed or accepted (below).
- Plan approved by the owner on 2026-12-22: Claude implements, Sol reviews, chained Taskflow sessions. See `chain.md`.

- Merged into the local `main` on 2026-12-23, at the owner's word, after updating without stopping agents (TSK-23) and the dialog polish (TSK-54) came in from there. Not pushed.
  - `resumeSession` takes an options object as its last argument; `launchReserved` passes it on. The phone's check for a resume is `assertMobileChatAccess` in both features.
  - While a restart holds launches, a restore is refused with "Taskflow is restarting. Try again in a moment." and the chat stays in history.
  - Naming a chat and deleting expired chats count as work a restart waits for, with a label, like naming a task.

**Next step:** none, the chain ends here. The owner tries it; push, version and TestFlight are the owner's.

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

## What section 3 left for the next ones

- In `@taskflow/shared`, ready for mobile: `shortTabLabel(label)`, `groupClosedChats(chats, now)`, `filterClosedChats(chats, query)`, `closedTime(chat)` ("17:05").
- `closed-chat-store.ts` (desktop) recognises an old backend by its error text (`UNKNOWN_REQUEST`). Section 4 wants one shared function for that in `closed-chats.ts`: move it there.
- A restored chat keeps its session id, so everything kept per id has to go when it closes or comes back: tab, terminal, draft, running close. Most review findings were of this kind. Expect the same on mobile: the transcript cache, drafts and an open `SessionScreen`.
- The tab comes through the task or project record, before the restore answers. It is activated then and shows "Resuming session…" until the agent runs. The restore request may take 120 seconds.
- `running-closes.ts` lets a restore wait for the close of the same chat; `restoring-chats.ts` lets its tab through while another session of the owner is being created.
- `test-ws-server.ts` answers with a failure when the handler returns an `Error`.

Different from the plan:

- A failed ⌘⇧T shows an alert, "The chat can't be reopened", with the reason; `restoreLast` rejects with it. A chat closed during its own restore is no failure.
- Leaving the rename field without a change doesn't confirm a chat's name, Enter does. A name the machine can't save is taken back, with an alert.
- Texts the plan didn't name: "No matching chats.", "This machine is offline.", "Chats closed in the master workspace are not kept.", "Select a task or project to see its closed chats.".
- `WikiTree` has no arrow keys to follow, so the panel has its own (arrows, Home, End).
- `shortTabLabel` works without `Intl.Segmenter`, which the mobile engine may lack.

Accepted in 3:

- When another client closes a chat while the desktop restores it, the desktop shows "Session launch was cancelled".
- A desktop that was offline while another client closed and restored a terminal chat keeps the draft typed in it.

Tried in the desktop UI with real Claude chats, SDK and terminal: names, cut, tooltip, close, ⌘⇧T, panel, delete, light and dark. Not tried: the packaged Electron app and its menu item, the right split pane, two machines.

## What section 4 left for the next ones

- Closed chats on mobile: `mobile-core/src/closed-chats.ts` (list, restore, delete), `mobile/src/chats/` (`useClosedChats`, `ClosedChatList`, `ChatsPanel` for iPad, `ChatsScreen` for iPhone and narrow windows, `restore-chat.ts`).
- `closed-chats.ts` in `@taskflow/shared` has the texts both clients show and `isClosedChatsOutdated`; `useToday` in session-ui regroups the days at midnight in both.
- `layout.ts`: `chatsPanelMode(paneWidth)` says beside or over, `chatsEntry(windowWidth)` says panel or rows and menu.
- `forget-session-state.ts` drops what the app keeps per chat id. A chat that closes or comes back goes through it.
- `CLOSED_CHATS_CHANGED` has an optional `closedSessionId`, set when a chat goes into history. Phones need it: archiving a task closes its chats without a `SESSION_EXITED` that reaches them.
- `sendRequest` takes an optional `timeoutMs`; a restore uses it.
- `sidebar/SwipeRow.tsx` with `lib/swipe-row.ts` is a general swipe row. One is open at a time, through `SwipeGroupContext`.
- `navigation/ChatsRoute.tsx` hands the screen over to the panel when the window widens. `openRestoredSession` (`navigation/open-session.ts`) puts the chat on the stack without the Chats screen or a second copy of the chat under it.
- `sync-pen-icons.ts` can draw icons BearingKind never had, with the desktop's pen-icons config: add the name to `MOBILE_PLUGIN_ICONS`.

Different from the plan:

- `workspaceTarget` has `chats` (selects the task and opens the panel) and `restored` (a restore that ended after the screen had become the panel: selects the chat's tab, nothing else).
- A quick flick to the right closes a swiped row wherever it is; the plan only had the flick that opens. The distance counts from where the finger went down.
- The overlaid panel counts as covering the chat, so a reply under it stays unseen.
- On the desktop, a stale row of a chat another client has restored leaves that chat's draft and transcript alone.
- When a window widens, only the screen on top hands over. One under the Pair screen waits.
- The list is drawn once the header's height is known. LegendList keeps its content in place when the top padding grows later, so it opened scrolled under the header.
- `main` (`64b2a0ba`) was merged first (`b408c9b9`). `session-conversation-route.test.ts` no longer expects a 403: `main` removed the route limits of SDK sessions, by the owner's decision of 2026-12-22. An automated security review flagged that change in this branch too (`router.ts`, `session-routes.ts`, `session-lifecycle.ts`). It is `main`'s code and was left alone.

Seen: a chat that restores leaves the list at once, so an only chat leaves an empty list for about a second.

Accepted in 4:

- An unsent draft on a phone that was offline when another client closed the chat stays, as on the desktop.
- A restore that ends after the window became narrow selects the chat but doesn't open it: narrowing always shows the sidebar.
- When another client closes a chat in the moment the phone restores it, the phone opens it, says "This session has ended." and goes back. When another client moves it in that moment, the iPad stays in the old task.
- A deletion that fails after the list was left still shows its alert.

Tried in the simulator, dark and light, against a sandboxed backend. iPad 12.9": portrait and landscape, panel beside and over, draft and scroll kept, restore, delete, a window made narrow and wide with the panel open. iPhone: swipe, one row open at a time, menu, restore from both ways in, Back. After the review fixes: slow swipes, close from the menu, swipe, restore and Back on the iPhone; the review's iPad fixes only have tests. Not tried: VoiceOver (the actions are there), Split View beside another app (window resizing instead), a "Can't be restored" row, a real device.

Simulator notes: with a windowed iPad app, drive taps through an agent-device session on `com.apple.springboard` (screen coordinates); typing needs a session on the app. The old `com.kuindji.taskflow.mobile` build catches `taskflow://` links, so type the address and code. A seeded task without a `description` crashes the sidebar: bad data, not a bug.

## Section 5: what was checked

Real agents, 2026-12-23, sandboxed backend. Each chat was told a word, closed, restored, and asked to spell the word backwards.

| Agent | SDK: name, restore, remembers | Terminal: name, restore, remembers | Conversation deleted, then restored |
|---|---|---|---|
| Claude 2.1.357 | yes | yes | SDK read-only, terminal stays in history, both with the reason |
| Codex 0.179.0 | yes | yes | same |
| OpenCode 2.0.29 | yes | yes | same; the terminal opened an empty chat before `a137dffb` |
| Antigravity 1.6.3 | yes | yes | same; the terminal opened an empty chat before `a137dffb` |
| Kimi 2.10.2 | not tried, login expired | name and restore yes, no answer possible | terminal stays in history |
| Pi 0.74.2 | no SDK chat | name and restore yes, no answer possible (no API key) | terminal stays in history |

- **Terminal cases:** all as planned. First Codex message a minute after launch; two Codex chats in one folder, one unused; Claude after `/clear`, with and without a new message; Claude and Codex closed while working.
- **Older version and back:** the backend from `64b2a0ba` on the same data left the closed chats alone; Claude and Codex restored afterwards with their transcripts.
- **Crash:** `kill -9` 1 to 60 ms into a close and a restore, five times each, with a 15 MB transcript: always in one place, transcript whole.
- **Older clients:** the desktop UI of `64b2a0ba` in headless Chrome, and its `mobile-core` over a real pairing: closed chats are no tabs, no errors. The old iOS app itself was not run.
- **Full checks:** typecheck and lint clean. The only failures are the known ones (`startFlow`, TUI `controller.test.ts`, mobile `ChatFeed` and `HtmlRender`), plus `wiki-index` once under load; it passes alone.

A terminal chat whose first Enter only answered the agent's own question (trust this folder?) counts as used: it goes into history, and next to another used chat of that agent in the folder neither gets a conversation.

Accepted in 5:

- Two attached machines that share one data folder: the desktop keys workspaces by task id and takes the first machine that has it, before this branch too. There ⌘⇧T can restore the other machine's last chat. Nothing is lost.
- A generated name is lost when another instance archives the task in the seconds the name takes.
- When an agent's whole store is gone, nobody can tell whether the chat still exists, so the agent is started. OpenCode and Antigravity then open an empty chat.
- Another instance archives the task in the same moment as a failing transcript read, or unarchives it within the close: the chat is hidden or on both lists until the next start.
- A close that fails on the disk still drops the unsent draft.
- The phone's Chats screen stays open when its task goes before the first load of everything has ended.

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
- `packages/tui/src/sessions/controller.test.ts` ("returns to interrupted after a failed resume") fails on `main` too: the test doesn't await its rejection. `SdkSessionPane.test.tsx` and `menu-primitives.test.tsx` failed once each under load and pass alone.
- Desktop UI over CDP: send real key-down and key-up events for ⌘ and ⇧, or the terminal stays blurred. Editing a test file makes Vite reload the page, and the task has to be opened again.
- `ChatFeed.test.tsx` ("keeps expanded full-screen modal open…") and `HtmlRender.test.tsx` ("shows title and expand button…") in mobile fail on `main` (`64b2a0ba`) too.
- `mock.module` leaks between test files: run React component tests one file at a time.
- Never bring an app to the front while testing. One simulator at a time; shut it down after.

## Tell the owner at the end

- Chats open when this ships keep their names.
- Two terminal chats of one agent in one folder, both messaged before either is identified, can't be restored (not Claude, Pi or SDK).
- Terminal Claude waits up to 2 seconds per message for the report hook; normally not noticeable.
- iPad in a narrow Split View reaches Chats as on iPhone.
- An automated security review flagged that SDK sessions have no route limits (`router.ts`, `session-routes.ts`, `session-lifecycle.ts`), so an agent can start sessions with more access than its own. That is `main`'s code and the owner's decision of 2026-12-22.
- A terminal restore that fails within 10 seconds goes back to history with the reason.

- Kimi needs a new login and Pi an API key before their chats can be tried for real.
- With two machines on one shared data folder, ⌘⇧T may restore the other machine's last chat.

## Log
