# Handoff

## Status

- Spec approved by the owner on 2026-12-22. Plan written the same day.
- Reviewed by Codex (gpt-6.2-sol): round 1 found 13 points, round 2 another 13, round 3 nine, round 4 seven, round 5 four. All are worked in except the ones below. The fixes from round 5 weren't reviewed again. One half of a point was declined: a send already reserved when the wait starts may still go out, because it shows as `working`. Declined from round 5: the text of an unconfirmed message can be lost if the disk also fails during a forced restart; the owner is still told to check that chat.
- Plan approved by the owner on 2026-12-22: Claude implements, Sol reviews, chained sessions. Protocol: [chain.md](chain.md).
- Section 1: done on 2026-12-22, numbers below. No code, so no review.
- Section 2: done on 2026-12-22, commits `50e55aa6` to `af9e317d`. See "Section 2 as built".
- Section 3: done on 2026-12-22, commits `c727d386` to `e5761e90`. See "Section 3 as built".
- Section 4: done on 2026-12-23, commits `3b9db35a` to `d39b99ff`. See "Section 4 as built".
- Section 5: done on 2026-12-23, commits `af0104f0` to `396f071e`. See "Section 5 as built".
- Section 6: done on 2026-12-23, commits `c13d3afa` to `48a727ba`. See "Section 6 as built".
- Section 7: done on 2026-12-23 up to 7.8, commits `6bb68cd9` to `51e9e940`. See "Section 7: what was run".

- Merged with `main` on 2026-12-23. See "The merge".

**Next step:** the owner's: 7.8, a real packaged update. It needs two releases, because the old version has to have this code, too.

Update this file at the end of each section: what is done, commit hashes, anything that differs from the plan.

## Read first

The plan index, then only your section's file, then the parts of the spec it covers.

## Facts

- Checked on 2026-12-22 with real Claude chats (SDK 0.3.341):
  - Resuming a chat that never had a turn fails: `No conversation found with session ID`. Starting with `sessionId: <same id>` works.
  - `CronCreate` timers, repeating and one-off, are back after a resume.
  - `background_tasks_changed` arrives when a background command starts (`task_type: "local_bash"`) and again, empty, when it ends. Entries with `ambient: true` are not real work.
- A detached Bun process survives its parent, but this plan doesn't use one.
- Flow steps and scheduled runs always run as terminals (`resolveEffectiveMode` in `session-lifecycle.ts`). Scheduled runs are `internal`, have no session ref and can't be resumed.
- `queueHeld` is set by Stop, by a failed or interrupted turn, and by every resume. Stop and failed turns only set it when it isn't set yet, so clearing it afterwards can undo a fresh Stop.
- A queued message being handed to the agent is saved as `uncertain` until the agent confirms it.
- `hasPendingBackgroundWork` in `claude-driver.ts` is never cleared. Don't use it for this.
- Desktop, terminal agents and attached remote machines share one API token (`local`). Phones are `mobile`, SDK chats `sdk-agent`.
- `autoUpdater.quitAndInstall()` goes through `before-quit`, whose cleanup sends `POST /api/system/shutdown`. In a planned restart the backend has already exited by then.
- oxlint ignores `.worktrees/`: lint with a copy of the config outside the ignore, or the run checks nothing.
- React component tests: run one file at a time, `mock.module` leaks between files.
- Sandboxed desktop UI: `VITE_BACKEND_TOKEN` (line 2 of the port file) and `TASKFLOW_UI_ORIGINS=http://localhost:<port>` on the backend.

## Section 2 as built

What Section 3 and 4 need to know beyond `02-chats.md`:

- `beginStopping()` on the manager is new. It marks the start of a shutdown, holds sending for good and stops a reserved queued send right before the driver call. `prepareForShutdown` and `stopAllSessions` call it. The coordinator calls it in step 6, in the tick of the commit.
- A chat whose process couldn't be stopped is not in `listActivity()`; otherwise the wait would never end.
- A direct send or steer that is unsettled when its chat stops is saved by the stop itself (`keepCutOffSends`), so it also works when the driver never answers. The sender gets `Couldn't confirm whether the message was delivered`.
- From `beginStopping()` on, an agent that exits by itself goes through `stopSession` too, and the lifecycle keeps its chat as `interrupted` instead of deleting it.
- Queue saves that must not fail may be up to 512 KB; new messages keep the old limits. Together with a full queue (128 KB), a direct message above about 384 KB that is unconfirmed when its chat stops can't be kept. It is logged; the restart list reports the chat, an ordinary quit doesn't.
- `continueAfterRestart` answers `paused` while sending is held, too. If the first queued message is `uncertain`, the queue stays on hold even with `releaseQueue`. If the owner pressed Stop, the unread mark isn't set either.
- While sending is held, creating a chat fails if its first message can't be saved or the agent exits before that.
- If the owner already uses a chat when its hand-off comes, the continue message becomes the first one in its queue, where the owner sees it. `mayHandOff` returning true is still the moment of the hand-off. A turn that failed since the resume keeps the queue on hold; the message goes out anyway if the chat is idle.
- A Codex process that is alive but never answers `turn/start` keeps its chat `working`, so the wait doesn't end by itself. Update now is the way out.
- `src/index.ts` writes the port file well before it installs the SIGTERM handler. A SIGTERM in between kills the backend with code 143 and no cleanup. That was so before; keep it in mind when changing `shutdown`.

Accepted, because each needs a rare coincidence and no message of the owner is lost:

- A follow-up saved in the same milliseconds in which the owner's turn ends can go out before the continue message.
- Two forced restarts during one turn can give the agent the continue text twice.

Tests:

- Run them with `SHELL=/bin/bash`. With zsh, a stale pyenv lock made every login shell wait 60 s.
- Fail without this section's changes too: `flow-runner` ("pauses and marks the action failed if session launch fails") and `stdio-bridge` ("backend bridge subcommand…").
- Fail now and then on a busy machine, a different one each time: `wiki-index`, `file-watcher`, `platform` (the SIGTERM gap above), `session-sdk` (move racing archive), and older `sdk-session-queue` tests with short fixed waits. Run them alone before looking for a cause.
- `bun fmt` on a folder also rewrites JSON fixtures. Format single files.

## Section 3 as built

What Section 4 and 5 need to know beyond `03-coordinator.md`:

- **For the resumer:** `RestartResumerControl` in `restart-coordinator.ts` is the part of it the coordinator uses. `index.ts` passes a stand-in that does nothing; replace that. `restartResumeFile` is created there too, and `discardPending()` already runs at boot.
- `RestartResumeFile.update(id, …)` and `removeList(id)` do nothing when the active list has another id or is gone. An ordinary quit deletes the active list at once in `onShutdownRequest()`, so a resumer that is still working then saves nothing and gets no error.
- `ChatActivity` has three new fields, `queued`, `unread` and `turnFailed`. `getResumableChat` in the lifecycle finds the saved ref, also while a chat is being resumed or moved.
- What the list holds: chats being created are left out, because their creation is cancelled. Chats being resumed are in it with `queueHeld: true`. Closing chats are left out. An unfinished entry from the resumer is merged with the live chat: `heldChats` of both, `queueHeld` from the entry, or true if a message is unconfirmed, a turn failed since the resume, or the owner pressed Stop.
- While launches are fenced, creating or resuming fails with `Taskflow is restarting. Try again in a moment.`
- **For the desktop app:** `POST /api/system/restart` answers 200, 409 (`not-ready`), 500 (`save-failed`), 400 (invalid), 403 (not a local client) and, for `wait` while the data folder moves, 503.
- A new `wait` replaces an older one with another id: the older id is refused from then on and its running commit is ended. While a wait is on, a commit with another id is `not-ready`. A commit without any wait works; it takes the holds and gives them back if it fails.
- A cancel that wins answers as soon as everything is undone, even if a save or look-up still hangs. A forced commit without a list looks nothing up.
- Any request in progress is a blocker, however short. The window should show it only once it is 2 s old, as planned in Section 6.
- After a commit the backend waits at least 300 ms before it stops its server, so that the answer gets out.
- A restart after a data folder change counts as an ordinary quit: no list.
- A shutdown request that arrives while the backend still starts now waits for the shutdown function. Before, it ended the process at once, without cleanup.
- Limits (drain 2 s, forced drain 5 s, settling 2 s) are in the coordinator's `limits` and can be shortened in tests.
- `tests/restart.test.ts` runs the real backend with a fake Kimi CLI. It is a good start for a test of the whole way back in Section 4.

Declined from the review:

- A resume that reaches its last step while launches are fenced fails, even if the commit is undone afterwards. The plan asks for it; the chat stays resumable.
- A commit with another id that arrives while the winning one runs is answered `committed`, because the restart is happening.
- If a write to the config folder hangs for good, the next restart hangs too until it is cancelled. Nothing else in the app could save then either.

## Section 4 as built

What Section 5 to 7 need to know beyond `04-resumer.md`:

- `restart-resumer.ts` does the work. `index.ts` calls `load()` before the handlers are registered and `start()` once the SIGTERM handler is installed. It doesn't wait for the connectivity check.
- The limit of 5 is for resuming only. A hand-off doesn't take a slot, so a chat that waits for its held chats, or for a wait to end, holds nobody up.
- `resumeNow` answers as soon as the chat is live, before its hand-off. If it waited, a Resume during a wait would be a request in progress that never ends. If the chat is already being resumed, it joins that resume.
- A failure is final only while nothing is paused. A resume that fails while the next restart is being saved gets a new try after it.
- An agent that ends by itself before its hand-off is reported at once; its session is deleted, as always when an agent ends. "Go to session" then opens only its task.
- An agent that doesn't answer its message within 30 s no longer holds up the others and the report. It isn't reported: it shows as working. A later failure is only logged.
- A chat the owner closes is never reported, except in the few milliseconds noted below.
- `onShutdownRequest()` in the coordinator now pauses the resumer, so an ordinary quit reports nothing.
- The data folder can't be moved while chats are being resumed or the report isn't saved (`isRunning()`).
- `startTimeoutMs` in the driver's start context is 60 s for these resumes only. The app's own requests time out after 30 s, so pressing Resume on a very slow chat can show an error although the chat then comes back.
- `notify.ts` saves and broadcasts a notification. With an `id` it does so once.
- A notification of a Master chat has an empty `projectId`. The popover shows "Master Workspace", and "Go to session" opens it if it is on the primary machine. The TUI wasn't changed or tested for this.
- Not checked here: how the window shows chats that come back by themselves. That belongs to the run in Section 7.

Real check on 2026-12-22 with three Claude chats (Haiku) and a forced commit: the backend exited in 0.9 s with no agent left. After the start, all three came back; the list was gone 3.6 s after the process was started. The chat with a queued message still knew the number from its first turn, the never-used chat answered its held first prompt, and the cut-off one got exactly one continue message and finished. It ran before the fixes from the review and wasn't repeated; `tests/restart.test.ts` runs the same way back with a fake agent and passes on the final code.

Declined or accepted from the review:

- If marking one chat as tried can't be saved, chats whose own mark was saved are still resumed. That can't repeat them.
- A crash of Taskflow in the milliseconds between an agent's own exit and the save of its report loses that report.
- A chat that is closed in the milliseconds in which its failure is looked up is still named.
- If the agent refuses a "Send now" while its resumed chat still waits for the hand-off, the hand-off releases the queue anyway and the message goes out then. Nothing was delivered before, so it isn't sent twice.

Tests:

- UI tests must run from the repo root, one file at a time. From `packages/ui` they fail with `Cannot find module 'pen-icons/…'`.
- `Pi RPC discovery` in `runtime-detector` failed once under heavy load and passed alone.

## Section 5 as built

What Section 6 and 7 need to know beyond `05-desktop-main.md`:

- `restart-wait.ts` is the wait, tested with a fake clock and backend. Around it: `window-freeze.ts` (asks the window), `restart-menu.ts` (menu items), `relaunch-options.ts`. `main.ts` only wires them.
- The view's types (`RestartView`, `UnsavedReport`, `ForceRestartOptions`) are in shared, and `RestartCommitResult` moved there from the coordinator.
- `quitAndInstallUpdate` is gone from the bridge; the update dialog calls `beginRestart("update")`. `retry()` of the update controller only checks or downloads again: an install always goes through the wait.
- `stopBackendGracefully` now waits up to 5 s for the exit after a kill, on every quit.

Different from the plan:

- Quit works while the cover says `The old backend is still running.` Otherwise the owner would be stuck in the app.
- If an update got ready during a plain restart, it is installed: it would install itself on that quit anyway, next to the relaunched app. For the same reason a relaunch turns off `autoInstallOnAppQuit` (Windows and Linux; on macOS the update is already staged by then).
- `begin("update")` does nothing if no update can be installed.
- A wait the backend doesn't know any more starts again under a new id.
- After Cancel, a new wait shows at once, but its request goes out only once the backend confirmed the cancel. So Update now also works when it never does.
- Quitting while waiting sends no `cancel`: that would send the held messages just before the quit.
- A forced commit without an answer goes on by itself only if the owner already saw the backend as unreachable, or chose to go on without the list. Otherwise the cover stays and offers `Restart now`; pressing it goes on after another 15 s. The plan let every forced commit go on, which could have dropped the list without asking.
- `Restart now` after a Cancel that got no answer ends the old wait first and commits under a new id, because the backend may already refuse the old one.
- A key pressed between the last poll and the cover holds an automatic restart, too.
- A backend that exits to change its data folder goes through the wait, too (`dataFolderChanged`), so the app is started again exactly once, and not at all when the owner has quit meanwhile.

Checked on 2026-12-23 in a sandboxed dev app with a fake Kimi agent (Electron 45.3.3, macOS arm64):

- Restart Taskflow without chats: relaunched 0.4 s after the click.
- With a working chat and an idle one: waited, relaunched when the turn ended, both chats were back and the list was gone.
- Quit during the wait: quit, no relaunch, no resume list, no process left.
- An update whose install fails (a fake updater), forced while a chat worked: the app opened again with the chat, exactly one continue message, and the dialog about the failed install.
- Cancel: the wait ended in the window and the backend, and the chat went on working.
- A data folder change while unsaved work held a wait: one relaunch, on the new folder.
- Backend stopped with `SIGSTOP`, then forced: relaunched after about 26 s with the old backend gone.

Not checked: a real install (7.x), Windows, Linux. For an AppImage and the portable Windows build, `app.relaunch()` now starts the original file, because the copy they run from goes away with the app; that is untested.

Declined from the review:

- Quitting during a commit that never answers still lets a downloaded update install itself on Windows and Linux, once the backend has exited. That is what an ordinary quit does.
- A backend that crashes during a commit counts as exited, so the restart goes on without a list. Its chats have ended by then anyway.
- electron-updater deletes the old AppImage before it moves the new one in, and on Windows it doesn't notice an installer that fails to start. Both are so today. The list stays, so the chats come back when Taskflow is started again.
- A relaunched portable Windows build unpacks into the folder the old one is still deleting, so it may fail to start. `portable.unpackDirName: false` in `electron/package.json` would give each start its own folder. Not changed, because nobody could test it here.

Tests: `WebSocketProvider.test.tsx` and `MarkdownPane.edit.test.tsx` failed once under heavy load and pass alone.

How to run it again: the worktree has no Electron binary; unpack `~/Library/Caches/electron/electron-v45.3.3-darwin-arm64.zip` into a scratch folder and start it with `open -g -n … --env TASKFLOW_DEV=1 --env TASKFLOW_CONFIG_DIR=<scratch>` and a small wrapper app that sets the activation policy to `accessory`, turns `show()` into `showInactive()`, answers the native dialogs and then requires `electron/dist/main.js`. That way it never takes the focus.

## Section 6 as built

What Section 7 needs to know beyond `06-desktop-ui.md`:

- `stores/restart-store.ts` holds what main says; `isCovered` decides about the cover. `lib/input-block.ts` stops input under it and must stay the first import in `index.tsx`. `isDialogOpen()` counts the cover, so the native menu's commands stop, too.
- `lib/unsaved-work.ts` is the report to main, `lib/draft-writes.ts` says which parts of unsent messages aren't stored, `lib/window-freeze.ts` answers the freeze.
- Drafts: `lib/draft-persistence.ts` (text and queued edits in `localStorage`, names start with `taskflow.`), `lib/draft-images.ts` and `lib/draft-image-db.ts` (IndexedDB `taskflow-drafts`). The composer knows only the `ComposerImageStore` it gets as an optional prop; the phone app passes none and works as before.
- `lib/data-dir-change.ts` is the only way the settings change the data folder.

Different from the plan:

- For a plain restart the texts say "Restarting now may stop…", `Restart anyway` and `Restart without resuming`. The dialog also opens by itself on a new error and when main asks about unsaved work.
- Detaching a machine keeps its drafts in memory, also those that couldn't be stored. The plan let them go and loaded them back.
- A message still on its way holds the composer of that chat, also after switching tabs. Before, a second Enter there sent it twice.
- A message that a forced restart cut off is in the queue as `uncertain`. The window recognizes it by its `clientMessageId` and doesn't offer it as a draft as well.
- Removed images are noted in `localStorage` until the database has deleted them. Sending waits up to 5 s for the stored images after a start.
- A message or an edit that arrived although its answer was lost is recognized, too: by `clientMessageId` in the queue, by its text after the last known item in the transcript, or by the new revision of the queued message. While an edit is being saved, its composer takes no images.
- Only an error the backend answered (`RequestRefusedError` in shared) counts as a refusal. After any other error the outcome is unknown, and the window looks for the message.
- Images that don't fit a draft when an edit's images join it stay stored and are added when there is room.
- An edit moves to the new revision when its queued message is changed elsewhere, with a notice. Otherwise every save would be refused. When the message goes out meanwhile, the edit's new images join the draft.
- Failed draft writes are tried again every 30 s and before a restart.
- A row for a scheduled run opens the schedules only while this machine is the primary one. The dialog would show another machine's schedules otherwise.
- The "Data Folder Changed" message is gone: the cover is up at that moment.

Checked on 2026-12-23 in a sandboxed dev app with a real Claude chat (Haiku): text and an attached image were back after Restart Taskflow; sending them emptied both storages; with the chat working, the dialog and the hint showed, and the app restarted once when the turn ended. Repeated on `ddc1f1df` (after review round 3; the two later commits only change queued edits), also with text typed while the restart waited: it was back afterwards.

Declined in the review: after 5 s of waiting for the image database, sending is allowed, or a broken database would block the chat (the images stay stored). A message is recognized in the transcript by its text and place, so the same words sent from another device after a lost answer count as arrived. Native view toggles such as Word Wrap still work under the cover; nothing is lost by that.

Failing before this section, too: `ChatFeed.test.tsx` and `HtmlRender.test.tsx` in the phone app (one test each, their stand-in button doesn't take a function as children). `menu-primitives.test.tsx` and `MarkdownPane.edit.test.tsx` fail now and then.

Not checked by hand: the data folder change from the settings, a hosted browser view under the cover.

Start the sandbox with a clean environment (`env -i HOME=… PATH=… open …`). `open` passes the session's `TASKFLOW_*` variables on, and they point to the owner's running app. The wrapper also needs a `dist` link to `electron/dist`, or the preload isn't found.

## Section 7: what was run

Sandboxed dev app (Electron 45.3.3, macOS arm64) with 15 real Claude chats (Haiku, SDK 0.3.341), on 2026-12-23. The machine was loaded (load average 26–143).

- **Restart Taskflow, waiting (7.2).** The chats: two in a turn, one in a turn with a queue that was stopped during the wait, four idle, one waiting for an answer, one with a background command, one with a registered dev server, one with a queue, one with a queue on hold, one with its own timer, one that started another chat during the wait, one never used. The dialog said "9 of 16 ready". After the answer and the last background command the app restarted by itself, and all 16 were back 13 s after the list was saved. Queues went on in order, both held queues stayed on hold, a message sent during the wait went out afterwards, "Send now" was refused with the reason, the starter was told that its chat runs, unread marks were back. No chat got a continue message.
- **Restart now (7.3).** Run twice. The second had every state, also a chat waiting for an approval: 7 cut-off chats with exactly one new continue message each, the other 10 with none; back in 9.8 s. The first hit chats that were still being resumed from the restart before; they carried over and came back.
- **Cancel (7.4).** The queue and the new chat went out, a queue put on hold by Stop stayed on hold. Dev backends own no schedules, so that part ran on a backend without a window: a schedule due during the wait started right after Cancel.
- **A chat whose folder was gone (7.5).** One notification, `Couldn't resume 1 chat after the restart: lostfolder.` The other 18 were live.
- After four restarts 14 of 14 chats still knew the number from their first turn, the timer still ran, and the never-used chat answered its first message.
- The full set with **Restart now** once more, twice: 8 and 9 cut-off chats with one new continue message each, the others with none, the list gone after 38.7 and 24.6 s. The second time was on `8c413035`; the three small fixes after it (typing in browser tabs, two about queued edits) have only their tests. An ordinary quit before that left every chat stopped, and no list.

**Not tested:** a real packaged update (7.8), Windows, Linux, and Kimi, whose CLI still isn't logged in on this Mac.

**Open, for the owner to decide:** in one of seven forced restarts the commands that the agents had running (five `sleep`, one dev server) went on after their agents were gone. Taskflow asks `ps` which processes belong to an agent; that time every `ps` hung past its 2.5 s limit, twice in a row, so only the agents themselves were stopped. It normally takes 0.05 s, and 0.3 s for 54 at once; why it hung wasn't found, but other agents were loading the machine heavily (load average 143). This branch changed neither that code nor its limits, and an ordinary quit uses them, too. After such a restart, a cut-off build can still be running while its agent is told that it was stopped. The continue message asks the agent to check first, and in the run one agent did find its old command. A fix would be a longer limit during a restart, one shared `ps` for all chats, or trying again after the start.

Seen and left alone:

- A chat whose background command or dev server was stopped by the restart shows one empty turn after it comes back. The Claude CLI reports the stopped command that way.
- Entries of stopped dev servers stay in the dev server list until they are removed, as after any quit. The count in the dialog leaves them out.
- The restart that took 38.7 s did so because one step waited for its 30 s limit. The chats were live after a few seconds.
- While a remote machine is the primary one, a row for a chat in this machine's Master workspace does nothing, like the rows for schedules. Switching machines detaches the others, so a row doesn't do that.

Tests: everything passes except these, which fail without this branch's changes, too (the last full run was under load, and what else failed in it is listed after them): `flow-runner` ("pauses and marks the action failed if session launch fails"), `controller.test.ts` in the TUI ("returns to interrupted after a failed resume…"), `ChatFeed.test.tsx` and `HtmlRender.test.tsx` in the phone app. `wiki-index` fails now and then, on `main` as well. `git-service` and `git-history` run into their 5 s limit now and then; neither they nor their code differ from `main`. `platform.test.ts` ("starts and stops an isolated backend") fails now and then with code 143, fixed by the merge. `WebSocketProvider.test.tsx`, `SdkSessionPane.test.tsx`, `menu-primitives.test.tsx`, `git-worktree`, `file-watcher`, `sdk-session-queue`, `session-sdk` and "bounded wait reports installing" failed once under load and pass alone. Typecheck, lint and format are clean.

Whole-branch review by Codex (7.6): eleven rounds. The last one was clear apart from a small follow-up, which was fixed without another round. Fixed on the way, each with a test that failed first: messages or edits that could go out twice or get lost when an answer was lost, a Kimi skill prompt cut off before it was sent, held messages after Quit, a Stop during a release, **Try again** in the dialog, slow dev server checks that could keep a restart from finishing, a window that didn't open while the backend hung, an agent that refuses to continue late, and typing in browser tabs. Declined, because each needs a rare coincidence:

- An ACP prompt still on its way to an agent that has stopped reading, during a forced restart.
- A second forced restart while an agent hasn't accepted the continue message yet: its queue stays on hold. If the agent refuses the message during that restart, nobody is told. No queued message is lost.
- After a crash of the window, the wait goes on behind the blank window until it is reloaded.
- Typing that begins in a browser tab in the moment of the restart, after ten quiet seconds.

## The merge

`main` (`6d744b4d`) was merged into the branch in `4356014d`, with conflicts in 15 files. What isn't obvious from either side:

- `main` gave SDK chats full access (`f7ceadec`), so `canSessionControl` from Section 2 is gone. The started-by links are still kept and restored, as information only.
- A resume passes on which chat asked for it, for the phone links, also when it comes before the resumer's own turn (`resumeNow`). It doesn't record that chat as the starter.
- The "about to restart" notice is only given to an SDK chat that starts another SDK chat. A terminal session starts at once.
- `main`'s early signal handlers are kept. A signal before the server is up waits for `shutdown` to exist, which fixes the exit code 143 in `platform.test.ts`.
- A restart waits for a running CLI update (`main`'s update button) and shows it as "Updating Claude"; none begins once the restart does. **Restart now** still leaves the installer running, and a chat that resumes while its CLI is being replaced can fail its one try. Changing the data folder is refused while an update runs.

Run on the merged build, in a sandbox with eight Claude chats: **Restart now** with three chats working, one asking, one with a background command, one stopped with a held message, one idle and one unused. The five interrupted chats got one continue message each, the held message stayed held, the other chats got nothing, and no command was left running.

Codex reviewed how the two sides were combined and found four points. The CLI update was fixed. Declined:

- A Codex `/review` that got no answer for 20 s, and that Codex starts after all in the moment of a restart, is lost. The owner was told by then that it isn't known whether it arrived.
- A chat started from a phone that asks for the resume of a chat which is already resuming doesn't link its phone to it. That chat came back by itself; asked a second later it would be live, without a link, too.
- If a phone is unpaired in the milliseconds between a chat's request to resume another one and the resume, that one's try is used up. The owner gets the report about it.

Leftover commands after a forced restart on a very busy Mac are TSK-63.

## Measured (Section 1, 2026-12-22)

15 Claude chats (Haiku, SDK 0.3.341, one short turn each) in a sandboxed backend. The machine was busy with the owner's builds: load average 145–200 on 12 cores, 41–49% of memory free before each run. So these are times for a loaded machine.

| Resumes at a time | Runs | Total | Slowest chat | Failures | Peak memory (RSS, all agent processes) |
|---|---|---|---|---|---|
| 3 | 2 | 34.5 s, 10.3 s | **21.8 s**, 2.7 s | 0 | 2.7–3.3 GB |
| 5 | 3 | 7.2 s, 24.2 s, 6.6 s | 2.9 s, 8.7 s, 2.5 s | 0 | 3.6–3.8 GB |
| 15 | 2 | 8.1 s, 7.5 s | 8.1 s, 7.5 s | 0 | 3.6–4.6 GB |

- **`RESTART_RESUME_CONCURRENCY = 5`.** The rule in 1.1 would give 15, and this differs from it on purpose: 15 isn't faster in total, every chat then takes 5–8 s instead of about 2 s, which is closer to the driver's 20 s start limit, and the resume order would mean nothing.
- The 21.8 s was one chat in the first run with 3 at a time; it didn't happen again and the cause wasn't found. It did resume, but `DEFAULT_INIT_TIMEOUT_MS` in `claude-driver.ts` is 20 s and a chat gets one automatic try, so a busy machine can cost a chat its try. See the note in Section 4.
- Memory works, not only the process: after a resume, 15 of 15 chats still knew the number from their first turn.
- **Shutdown** through `POST /api/system/shutdown`, from request to exit: 1.3–1.6 s idle (2.5–2.8 s after 15 resumes at once), 2.6 s with all 15 in the middle of a turn (a running `sleep`). No agent process was left in any run. Well under 8 s, so the 5 s budget in `prepareForShutdown` and the 10 s in `stopBackendGracefully` stay.
- All 15 chats stopped in the middle of a turn resumed afterwards without a failure.
- A few chats log `handle.close() failed … process is still running` during shutdown. The killed process was only slow to go; none survived. Don't treat that line as a failed stop.
- **Unused ACP chats** (created without a prompt, backend restarted, resumed, one prompt sent):
  - `antigravity`: works.
  - `opencode` 2.0.29: 3 unused chats answered after the restart. One more hit an OpenRouter credit limit, and one on a free model never answered, but a fresh chat on that model didn't either. The very first try failed with `Authentication required: provider authentication required`; it never came back and wasn't explained.
  - `kimi` 2.10.2: **not tested**, its CLI isn't logged in on this Mac (`provider managed:kimi-code has no credential configured`). A new chat fails the same way, so this says nothing about resuming.

## Log

- 2026-12-23, merge: see "The merge".
- 2026-12-23, Section 7: verified in a sandbox and reviewed as a whole by Codex, see "Section 7: what was run". The chain ends here.
- 2026-12-23, Section 6: built and reviewed by Codex (five rounds; the last one's finding was fixed without another round; what was declined is under "Section 6 as built"). No later section changed.
- 2026-12-23, Section 5: built and reviewed by Codex (six rounds; the last one's finding was fixed without another round; what was declined is under "Section 5 as built"). Section 6 got notes about the bridge and the cover.
- 2026-12-23, Section 4: built and reviewed by Codex (four rounds; what was declined is under "Section 4 as built"). No later section changed.
- 2026-12-22, Section 3: built and reviewed by Codex (three rounds; what was declined is under "Section 3 as built"). No later section changed.
- 2026-12-22, Section 2: built and reviewed by Codex (five rounds; what the last one found is under "Accepted"). Changed because of it: `beginStopping()` in step 6 and `unpause()` after a hold in Section 3, the meaning of `paused` in Section 4. Resuming an unused Claude chat was checked with a real one.
- 2026-12-22, Section 1: measured. Changed because of it: the limit in Section 4, the ACP part of Task 2.3, a Kimi check in 7.2.
