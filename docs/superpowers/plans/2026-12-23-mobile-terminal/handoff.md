# Handoff

## Status

- Spec approved by the owner on 2026-12-23 (`21495eaf`).
- Plan written 2026-12-23, base `6369f437`. Approved by the owner on 2026-12-23, to run as chained Taskflow sessions.
- Codex reviewed it three times; every finding was fixed in the plan or is an accepted limit below. The main change since the first draft: once a phone has used a terminal, the backend answers its queries, instead of the phone. The spec says the same now.

**Next step:** none for an agent. All six sections are done and `main` was merged in on 2026-12-24 (see "Merge with main"). The owner tries it (list under Section 6). The version bump and the TestFlight upload are the owner's call.

Update this file at the end of each section: what is done, commit hashes, anything that differs from the plan.

### Section 1: native view. Done 2026-12-23, gate passed

Commits `d81e59a8` (module, download script, licences) and `1c9b29b3` (probe, fixtures, recorder). Neon found no P1 or P2 in one round.

| Check | Simulator, Debug and Release | iPhone 15 Pro, Debug and Release |
|---|---|---|
| Claude, Codex, shell: text, colours, cursor against xterm.js | same | same |
| Order (40 columns, 1 MB, 54 columns, one line, no size yet) | right, widths 40 and 54 | right |
| 5 MB in 16 KB writes | 0.3–0.4 s, 5–6 late frames, longest 31 ms | 0.1 s, 1 late frame, longest 25 ms |
| Typing, swipe in both screens, long press menu | works | works |
| Return, Delete, Paste, Select Text | works (Debug) | not tried; Paste would show the owner's clipboard |
| Hardware Ctrl+C, Shift+Tab, Up, Ctrl+[ | works (XCUITest, simulator only) | not possible with agent-device |

Differs from the plan:

- **`terminal-view.tsx` waits for the view to mount** (`onReady`) before it sends anything. Expo retries calls to a view it doesn't know yet, which could reorder them.
- **A new `terminalKey` makes a new native view**, so nothing of the previous terminal can reach it.
- **A collapsed view reports no size.** It would report 1×1 and shrink the terminal everywhere.
- **Drawing fixes on top of t3code:** one-cell symbols are drawn as text (`⏺` came out as a clipped emoji), and italics are slanted because the app has no italic JetBrains Mono.
- The app also shows licences for simdutf, Highway and Wuffs, which are linked into libghostty-vt.

Open: the Escape key on a real hardware keyboard. XCUITest doesn't deliver Escape even to a minimal app, so only a real keyboard can prove it. Xterm underlines OSC 8 links and Ghostty doesn't; left as is.

### Section 2: shared size. Done 2026-12-23

Commits `4ef87286` (shared attachment logic), `c10c055f` (who shows a terminal), `c7328098` (resize in order, query answers), `af8236bd` (smallest viewer), `c33209ad` (desktop), `ae2a06b8` (TUI), `409187e4` and `ccbfd174` (after the checks). Neon found one P2 in the first round, a terminal that moved to another pane and was hidden at once kept its size. Fixed; the second round found nothing.

Checked in a sandbox with two browser windows of different widths: both drew the smaller columns and rows (each axis on its own), and closing the small one widened the other. A browser tab in the background doesn't draw, so it changes size only when it is shown.

Differs from the plan:

- **Shared helpers, for the phone too:** `createTerminalPresence` (attach, detach, the fallback for an older backend), `isReplyLikeKey`, `isUnsupportedRequest`, and `createGridQueue` and `createSnapshotRequest` in `terminal-catch-up.ts`, which the shared attachment and the TUI bridge both use.
- **Each process start is announced** with `TERMINAL_GRID` and a new revision, even when the size is the same. `PtyManager.getGridEvent` builds that message.
- **Interrupted desktop panes attach too**, so they count when the process starts.
- **The desktop sends its colours only when it attaches**, not on create, resume or restore.
- `TerminalSizing` also has `hasShared` and `subscribe`; the store's `resizeTerminal` is now `noteTerminalSize`, which only remembers the size.
- **TUI:** `resetResize`, `resetResizes` and `resetSessionResizes` are gone. A machine only comes back through the connection event that reconnects every bridge, and `reconnect` reports the size. OpenTUI sends Shift+F3 as `CSI 13;2~`, so it never looks like a cursor report there; `typed` is set all the same.
- The handler tests are in `tests/handlers/session-terminals.test.ts`, because `session.test.ts` uses a fake PTY.

Known test problems, not from this section: `flow-runner.test.ts` "pauses and marks the action failed if session launch fails" and the TUI's `controller.test.ts` "returns to interrupted after a failed resume" don't await `expect(...).rejects`, and fail. The second also fails on the code before the TUI commit.

`wiki-index.test.ts` fails now and then, also when run alone: it waits 4 seconds for a file event. On a busy machine some `git-service` and `taskflow-cli` tests run into their 5 second limit; they usually pass alone. `git-service` "throws when the path is not a git repository" failed 3 of 5 runs of its file on a loaded machine: it deletes the folder without awaiting its `expect(...).rejects`.

Run the backend suite with `bash docs/superpowers/plans/2026-12-22-chat-names-and-history/run-backend-tests.sh`; the script isn't executable.

### Section 3: phone access. Done 2026-12-23

Commits `d1a7bd36` (messages and delivery), `f235172c` (start, resume, rename, close, restore) and `a527676c` (saved output at the phone's width). Neon found no P1 or P2 in one round. Everything is checked over the socket or in unit tests with fake processes; no app or device was used.

The full backend suite ran on the final code, on a busy machine (load 50): typecheck clean, 4,101 pass, 4 fail. Those are the known `flow-runner` and `git-service` tests, and one each in `platform.test.ts` and the `taskflow-cli` tests that hit their time limits and passed twice when run again by file. `pty-manager-snapshot.test.ts` failed once in one run, then passed about 75 times; which test it was is unknown. Several of its older tests wait a fixed 50 ms for a real process.

What the app can use:

- `SYSTEM_INFO` has `terminals: { version: 1 }`.
- Attach, snapshot and input need a running terminal, and otherwise fail with `This terminal isn't running`. Detach always works. `TERMINAL_RESIZE` is refused.
- `SESSION_CREATE` takes `mode: "cli"` with any agent, or `type: "shell"` with neither a mode nor a path. Without a system shell it fails with `No shell found on this machine`.
- `SESSION_HISTORY` with `fit` returns plain lines at that size, with up to 2,000 above the screen. It works for running and saved terminals.

Differs from the plan:

- **A full-screen app's last screen comes below the older output**, instead of replacing it. Empty rows at the end are dropped, and the cursor goes to the line below the last content, not to the bottom of the screen.
- **A cut log without any line break, BEL or escape is kept whole.**
- **History is read in the session's queue and rendered outside it**, then a phone's access is checked again. For a phone it comes from the session's own owner, not the one it names.
- **`noteActivity` runs in the guard**, after the pairing check.
- `systemShellPath` is a required dependency of the session handlers. `assertMobileChatAccess(callerCtx, owner)` no longer takes the session or an action.
- The guard and handler tests for starting and closing are in `auth.mobile.test.ts`, not `session-sdk.test.ts`. `tests/fake-terminals.ts` (`createFakeTerminals`) is a real `PtyManager` over fake processes.

A task archived by another instance: its terminal can be used from the phone, but not closed, renamed or resumed.

Rendering a full 256 KB log takes 0.1 to 0.2 s. Each size change in it adds about 5 to 10 ms.

### Section 4: the terminal screen. Done 2026-12-23

Commits `6b2fdaf5` (keys and paste), `d93416b1` (controller), `51017a43` (screen), `aa62d7ec` (session menu), `e213127f` (small clean-up), and `9ee9dda7`, which repairs two older tests: the button stand-ins in `ChatFeed.test.tsx` and `HtmlRender.test.tsx` had been out of date since `755aedb4`. Neon found no P1 or P2 in one round.

Checks: 115 test files of mobile, mobile-core and session-ui, 1,219 pass. All seven packages typecheck, lint is clean. Backend suite at load 200: 8 failures. The `sdk-session-queue`, `acp-protocol`, `jsonrpc-stdio`, `file-watcher` and `wiki-index` ones pass by file; the known `flow-runner` and `git-service` ones remain.

Checked on the iPhone and iPad simulators (Debug) beside a desktop window, reading the shell's real size on the host:

- `ls`, `vim`, scrollback, Ctrl+C from the key bar, Copy from Select Text and Paste (bracketed).
- Control Center: no size change. Home: the desktop was at its full 87 columns within a second. Back: the phone's size and the screen returned.
- Rotation, landscape with the keyboard (3 rows left on the iPhone), iPad tabs, text size, rename, and the close prompt (cancelled). A frozen backend shows "Reconnecting…" with the keys dimmed, then recovers.

Not checked: a physical device, a hardware keyboard, a multi-line paste in the app (unit tests only), an agent's terminal, an older backend.

What Section 5 can use:

- `TerminalScreen` takes `sessionId`, `transport`, `obscured`, `topInset`, `topInsetReady`. `SessionScreen` shows it for every CLI session (`case "cli"`).
- `useConnection()` has `terminalsSupported` and `platform` (`getMachineFacts` in the connection controller).
- `confirmAndCloseSession` takes `session` (a part of `SessionRef`) instead of an id, a label and a flag. `promptRenameSession` is in `session/rename-session.ts`, `Banner` in `session/Banner.tsx`, `useKeyboardVisible` in `native/`.
- `ConnectionLostError` (mobile-core) means "wait for the next connection"; any other error is a real failure.

Differs from the plan:

- **A screen that can't be used:** an empty snapshot is asked for 4 times in total, then the terminal shows as failed. A snapshot that doesn't close a gap restarts the whole attach, up to 3 times. On failure or exit the controller detaches, so it doesn't hold the size.
- **Input is dropped while reconnecting**, and the keyboard stays up. The key bar is disabled unless the terminal is live, and gone when it ended.
- **Sizes:** the first is sent at once, later ones after 150 ms without a change.
- **Two native additions:** `dismissKeyboard` (React Native's own call doesn't know this field) and `onHardwareKeyboard`.
- **Key bar:** Paste is a word and the keyboard key a chevron, because there are no Pen icons for them. The terminal starts below the header's fade.
- **A lit modifier is ignored by sequences longer than 3 characters** (mouse reports, scrolling).
- **Close wording not in the plan:** an editor says "This stops the editor.", an interrupted shell has no message. The iPad's tab close button works for terminals too.
- In the menu, the "A−" and "A+" labels start 16 pt further right than the others, because that slot is wider than an icon.

### Section 5: starting, saved and ended terminals. Done 2026-12-23

Commits `28cee1e1` (saved and ended terminals), `cbe630c3` (start terminals and shells), `9e67d99a` (restore closed terminal chats), `a6f06116` and `f9a5db2d` (after the review). Neon found one P2 in the first round, a terminal moved to another task stayed stuck in the old iPad pane, and in the second the same for a move to a subtask. Fixed; the third round found nothing.

Checks: all 87 test files of mobile and mobile-core, 879 pass. Both packages typecheck, lint and format are clean. No other package was changed, so the other suites were not run.

Checked on the iPhone simulator (Debug) against a sandbox:

- New session with all six agents, Shell and the Chat/Terminal switch. A shell that ends with `exit 3` stays on screen with its exit line, without the key bar and menu, until Back.
- A Claude terminal: trust prompt, one question. Backend killed and started again: the saved output with Resume and Close. Resume goes on with the conversation; Close asks first and puts it into Chats; opening it there restores the terminal.

**Not checked in an app, for 6.6:** the iPad pane. An ended terminal should stay there without a pill until another tab or task is picked. A terminal moved to another task on the desktop should give way to the next tab. Also open: an older backend (6.7) and deleting a closed terminal chat.

How it works:

- `useKeptTerminal` (`session/use-kept-terminal.ts`) keeps a terminal on screen after its session left the list, whichever of the exit and the list change comes first. Without an exit within 3 seconds (archived, moved to master) the "gone" view takes over.
- `workspace-selection.ts` has `endedTab` and `leave-tab`, and `prune` needs the `previous` sections and `isOpen`, because a session that is still in some task or subtask has moved, not ended. `HomeSplit` prunes while rendering, because an effect would unmount the terminal first.
- `launchSession` (mobile-core) replaces `launchSdkSession` and starts chats, terminals and shells. `getStartableAgents` says what a machine can start.
- `terminal/test-terminal.tsx` has the device stand-ins that the terminal tests share.

Differs from the plan:

- **A shell is never interrupted.** The backend drops shells when it starts, as it did before, so the phone says "This session has ended." and goes back. Resume is missing only for an agent without a saved conversation.
- **The header keeps the name of an ended terminal.** On the iPad, a "gone" screen or the owner's own close makes room for the next tab.
- **Shell is chosen at first when no agent is shown**, and a lone installed agent is always shown.
- **Restoring always sends the terminal colours**; for a chat they change nothing.
- **A CLI session never holds an SDK subscription**, also not while it resumes.
- New task still offers chats only.

### Section 6: verification. Done 2026-12-23, waiting for the owner

Commits `3d11e81e` (a mobile test with too little time on a busy machine, fixture format) and `658bde5b` (desktop fix). Neon reviewed the whole branch in two halves. Mobile and native: no P1 or P2. Backend, desktop and TUI: one P2. A desktop terminal that was hidden, shown again and resized at the same moment could keep its size to itself, so the terminal ran at the wrong size. Fixed in `TerminalPane.tsx` with a test that failed before; round 2 found nothing.

**For the owner to check:**

- Escape on a real hardware keyboard. Return and Backspace too: XCUITest loses all three even in a plain text field.
- 6.4 with the Mac locked. Minimised and covered windows are checked.
- Locking the phone while a terminal is open. Not tried, because the phone was shared with other agents. Going Home gives the size back in 0.2 s.
- The TestFlight build and real use on mobile data.

| Check | Result |
|---|---|
| 6.1 suites | Typechecks pass, no lint errors in files of this branch. Left: the known `flow-runner`, `git-service` and TUI `controller` tests. About a dozen others hit time limits at load 700 to 1000; they passed when run again, or fail now and then on the base too. `SdkSessionPane.drafts` failed one of two reruns here and none of two on the base; not looked into. After `658bde5b` only its own test file, the UI typecheck and lint ran |
| 6.2 agents | Claude and Codex on the simulator: typing, ⇧tab, ⇧⏎, esc, three-line paste as one message. Claude and Codex on the real iPhone over Tailscale, five rounds of joining and leaving while Codex printed: both screens intact. Antigravity and OpenCode answered a prompt typed on the iPad. Pi and Kimi start and take keys, but aren't signed in |
| 6.2 restart | "Reconnecting…", then saved output with Resume and Close. Resume works for Claude, Codex and Pi |
| 6.3 size back | Leaving: at once, about 1 s in the simulator. Home: 0.2 to 0.8 s. Network cut: 35 s after the last message |
| 6.4 queries | 50 cursor and 50 colour questions, one answer each: visible, minimised, covered, no desktop, older desktop, and with the real iPhone app |
| 6.5 data | `yes` in another terminal: none of it reached the phone, 1,585 bytes in total |
| 6.6 iPad (simulator) | Pane and tabs; ctrl+c, arrows, ⇧tab and ⌘V from a keyboard; rotation (87×47 to 133×19 with the keyboard up); text size kept after a relaunch; an ended shell stays without a tab until another is picked; a moved terminal gives way to another tab; deleting a closed terminal chat |
| 6.7 versions | New desktop on an older backend works as before. New app on an older backend: "Update Taskflow on this machine to open terminals here.", chats work. Today's app on the new backend: chats work, terminals show the old card |

Seen and left alone:

- Blank full-width coloured rows in Codex's saved output wrap raggedly.
- Two desktops with the same terminal open both answer queries when no phone was involved (in the spec).
- Shells can't be moved to another task, only agents.

For testing: XCUITest waits a minute before each key, because the pulsing dots never go idle. Replacing `XCUIApplicationProcess waitForQuiescenceIncludingAnimationsIdle:isPreEvent:` with nothing makes it quick. Type with `typeKey` and send Return as `"\n"`. A new iPad simulator starts apps full screen; an old one may keep a narrow window.

### Merge with main. Done 2026-12-24

Commit `11094230` merges `main` (`789f818f`: master workspace, key requests, Attention tab, actions on the phone). Neon found no P1 or P2 in one round.

- **Terminals and shells work in master from the phone too.** The spec left master to TSK-58, which is in now. A move to master no longer cuts a phone off, so `evictPhones` is gone.
- **New session has both halves:** agents, Shell and Chat/Terminal, then the actions. Actions always start as chats on the phone, whatever their saved mode. Main's quick launch for a lone agent is gone, because the sheet always shows.
- `HomeSplit` prunes on master too, so a terminal that ends there stays on the iPad pane.

Checked on an iPhone simulator (Release) against a sandbox: the sheet in master, a shell there (typing, `exit 3` stays on screen), a Claude terminal there, its saved output with Resume and Close after the backend was killed. The iPad pane in master is only unit tested.

Tests: all suites ran on the merged code. Left are the known TUI `controller` test and `SdkSessionPane.drafts` ("an image the message can't take…"), which fails on `main` too. `wiki-index` failed once and passed alone.

Found on `main` and left alone: the phone's project list opens scrolled down by about the height of its header, so Master Workspace and the first project are hidden until you scroll up.

A Release build pairs only with a Tailscale address. Let the sandbox open its own port: `settings:update` with `{"mobileAccess":{"enabled":true,"tailscalePort":8450}}`, and turn it off again before stopping it.

## Roles

Set by the owner on 2026-12-23: Opus implements, Neon reviews. See `chain.md`.

## Facts

- **Sizes:** a client that attached is counted with its own size (`sizing.own()` on the desktop, `setActive` in the TUI). `term.cols/rows` is the shared grid, never report it. `TERMINAL_RESIZE` is only for older clients and older backends.
- **Desktop parsing stops when hidden:** `TimeBudgetedWriter` writes in `requestAnimationFrame`, and the main window keeps background throttling. That is why the desktop can't be the one that answers queries. When the window comes back it parses the backlog and answers old queries late.
- **The backend's headless xterm answers queries through `onData`**, which nobody listens to today: cursor, status, device attributes, mode and setting. Not colours. The desktop's xterm answers the same ones plus colours, and neither answers kitty keyboard queries.
- **xterm cuts the cursor's line when it narrows** instead of wrapping it. A fresh line at the bottom before the resize avoids it.
- **Accepted limits, not to be fixed:** modes lost with the start of a long log; F3 with a modifier on an older desktop; an older desktop drawing wrong beside a phone; no focus reports from the phone; a task archived by another instance; a slow phone missing the very last output of a process that ends; a size changed and changed back with no output in between isn't in the log; a read that finished just as its session moved to master still arrives.
- **Two layers refuse phones:** `ws/mobile-policy.ts`, and `assertMobileChatAccess` and `closeClientSession` in `session-lifecycle.ts`.
- **Session log lines** are `{ sequence, data, cols, rows }`, plus `restart: true` where a new process starts; readers skip fields they don't know. Reads take the last 256 KB.
- **`SESSION_CREATE` with type `shell`** needs a `shell` path from a local client; for a phone the backend fills it in.
- **t3code's view** clamps the shared grid to what fits (`VTTerminalViewport.resize`), which ours must not, and already handles wheel reports, DEC 1007 and synchronized output.
- **Dev sandbox:** `TASKFLOW_CONFIG_DIR=<scratch>`, `TASKFLOW_DEV=1`, `TASKFLOW_DEV_PORT=<port>`, `TASKFLOW_PORT_FILE=<scratch>/port.txt`; seed with `packages/mobile/scripts/dev-seed.ts`, pair with `dev-pair.ts`. The UI in a browser needs `VITE_BACKEND_TOKEN` (line 2 of the port file) and `TASKFLOW_UI_ORIGINS` on the backend. Metro started with nohup doesn't hot-reload: relaunch the app after edits.
- **The iPhone 15 Pro fits 53 columns at 12 pt**, not 54: the cell width is rounded up to whole pixels.
- **`TerminalGrid`** is in `packages/shared/src/types/ws.ts`; `TerminalResizePayload` extends it.
- **Terminal probe:** `EXPO_PUBLIC_PROBE=terminal`. Record fixtures with `bun packages/backend/scripts/record-terminal-fixture.ts <name>`. Never type blind into an agent: Codex's start-up menu begins with "Update now".
- **Opening the dev build:** launch it with `--initialUrl http://<host>:<port>` (`simctl launch` or `devicectl device process launch`). A `taskflow://` link can open another Taskflow app on the same simulator. Build with `APP_VARIANT=development`, also for Release, or it replaces the TestFlight app.
- **agent-device:** a tap right after `type` is lost, so wait 2 seconds. Taps in a windowed iPad app count from the window's corner. `clipboard write` and `simctl pbcopy` didn't reach the simulator; copying inside the app did. Hide Expo's floating button, which covers the menu, with `simctl spawn <udid> defaults write com.bearingkind.taskflow.dev EXDevMenuShowFloatingActionButton -bool NO` and relaunch.
- **Measure a terminal's size on the host:** `stty -f /dev/<tty> size`, with the tty of the backend's child shell from `ps`.
- **Mobile tests run from the repo root**, or they have no `document`.
- **The iPhone is shared with other agents:** look at `agent-device session list` before launching anything on it.
- **Devices:** see the owner's global instructions for agent-device. iPhone 15 Pro `00008130-001E1D611ABA001C`, iPad Pro `00008112-001615A90CA3C01E`. A locked phone refuses installs; `install-device.ts --generic` builds without it.
