# Terminal sessions in the mobile app (TSK-40)

## Why

The owner works in CLI sessions by default. On the iPhone and iPad those sessions are only a card
that says "Running in a terminal on <machine>". The app is meant to be remote control of their own
computer when they are away from it, so terminal tabs have to work there too.

Task text: "Now this is a big project. Being able to translate regular terminal tabs from desktop
to mobile."

## Goals

- Opening a CLI session in the app shows its live terminal: current screen, scrollback, output as it
  arrives, and typing.
- It works for every CLI session of a task or project: agents, plain shells and terminal editors.
- Text is readable on a phone without panning sideways.
- The owner can start, resume, rename and close terminal sessions from the app.
- Leaving the app or losing signal never leaves the desktop stuck at phone size.

## Non-goals

- Master workspace sessions. TSK-58 covers master access for the whole app. Nothing here should make
  that harder. (Since the merge with `main` on 2026-12-24, which brought TSK-58, terminals and shells
  work in master too.)
- Switching one session between CLI and SDK mode.
- Android, several terminals side by side on one phone screen, file links, and image paste.
- t3code's "attach visible output to a chat".
- Replacing xterm.js on the desktop or in the backend.

## Anti-goals

- Receiving the output of terminals the phone isn't showing. That wastes mobile data.
- A device drawing a grid that differs from the real one. That garbles full-screen apps.
- A pasted multi-line prompt being submitted line by line.
- Protective limits on what a paired phone may do in a terminal. Owner principle: the app must not
  lock them out of their own computer. Pairing and unpairing remain the control.

## Approaches

**Size when several devices show one terminal**

1. **One shared size, set by the smallest device showing it. Chosen by the owner ("Go t3code's
   way").** Every device sees the whole screen. The desktop is narrow while the phone shows the
   terminal.
2. Keep the desktop size and pan and zoom on the phone. The desk is undisturbed, but the phone is
   close to unusable at 180 columns.
3. Option 1 plus a "keep desktop size" switch. More control, and a second mode to build and test.

**Terminal on the phone**

1. **Port t3code's native view, built on `libghostty-vt`. Chosen: the owner said to reuse as much of
   their code as needed.** Native scrolling, keyboard, IME and text selection. It costs a 13 MB
   framework per architecture and a second terminal engine beside xterm.js.
2. Run xterm.js in a web view. One engine everywhere, but iOS keyboard, selection and scrolling
   inside a web view are weak, and those are most of what a phone terminal is.

## What exists today

- The backend keeps a headless xterm per PTY and serves `SESSION_SNAPSHOT`, sequenced
  `TERMINAL_OUTPUT`, `TERMINAL_RESYNC`, `SESSION_INPUT` and `TERMINAL_RESIZE`. Desktop and TUI use
  them.
- `packages/backend/src/ws/mobile-policy.ts` refuses all of these for phones.
  `isSessionMobileEligible` also refuses CLI sessions, and phones may only create SDK sessions.
  `session-lifecycle.ts` has its own refusals: `assertMobileChatAccess` (resume, rename, restore,
  delete) and `closeClientSession`.
- `TERMINAL_OUTPUT` goes to every connected client for every session. Nothing records who is
  showing what.
- `TERMINAL_RESIZE` applies at once, so the last sender wins, and other clients are not told.
- `createTerminalAttachment` (`packages/ui/.../terminal-attachment.ts`) already handles snapshot,
  gaps, resync and reconnect, and has no DOM dependency.

## Design

### Backend: who is showing a terminal

A small service tracks the clients attached to each PTY. Each has a size, or none while the terminal
is mounted but not visible.

- `TERMINAL_ATTACH { sessionId, cols?, rows? }` attaches the client or updates it, and returns the
  current grid. Without a size, the client is attached but doesn't affect the grid.
- `TERMINAL_DETACH { sessionId }` removes it. A closed socket removes all of that client's
  attachments.
- `TERMINAL_RESIZE` stays for older desktops. It sets the size as today while no attached client has
  one; otherwise it is remembered until they leave. Such a desktop may draw wrong while a phone shows
  the same terminal.
- The PTY and headless terminal take the smallest `cols` and the smallest `rows` over all sizes. If
  no client has a size, the last grid stays.
- `TERMINAL_GRID { sessionId, cols, rows, sequence, revision }` is broadcast whenever the grid changes. Output
  up to `sequence` belongs to the old grid, for the backend and every client.
  `SESSION_SNAPSHOT` also returns the grid it was taken at.
- A phone that goes silent keeps its size for at most about 35 seconds. It sends a heartbeat every
  15 seconds in the foreground, so silence means it lost signal. Its size returns with its next
  message.

This also changes two desktops, or a desktop and a TUI, showing the same terminal: the smaller one
now decides, instead of the last one to resize.

### Backend: phone access

- A new check allows terminal messages for live or interrupted CLI sessions owned by an active task
  or an existing project. It is separate from `isSessionMobileEligible`, so SDK-only messages still
  refuse CLI sessions.
- It covers attach, detach, snapshot, history and input, plus resume, rename, close, and
  restoring or deleting closed chats for CLI sessions.
- `TERMINAL_OUTPUT` and `TERMINAL_GRID` go to a phone only for terminals it is attached to. Desktop
  delivery is unchanged.
- Unpairing or disabling Mobile Access cuts access immediately. A move to master did too, until
  phones got master.
- `SESSION_CREATE` from a phone accepts `mode: "cli"` for agents, and type `shell`. The other fields
  refused today (`cwd`, `shell`, `editorId`, `filePath`, `line`) stay refused: the app
  has no use for them. `master` was refused too, until phones got master.
- `SESSION_SNAPSHOT` takes an optional scrollback limit. The phone asks for 2,000 lines; the full
  50,000 is too much for a mobile connection.

### Backend: replies to terminal queries

Apps ask the terminal questions such as cursor position or colours. Exactly one answer must come
back: two corrupt the app's input, and none can stall it.

- Once a phone has been attached to a process, the backend's own headless terminal answers until the
  process ends, and answers from clients are dropped. It always runs and is never behind.
- The desktop can't be relied on: it parses output in animation frames, which are expected to stop
  when its window is hidden or the Mac is locked. When it wakes up it answers old questions late, so
  those are dropped too.
- The phone never answers. A terminal started from the phone can ask before the phone shows it.
- Colours are the ones the phone draws with, or the desktop once the phone is gone.
- The backend recognises answers by their form, so desktop and TUI, older ones included, don't have
  to mark them.
- A session no phone has touched works as today, including two desktops answering twice.

(Changed after the plan review. The first version let the phone answer.)

### Desktop and TUI

- Attach when a terminal is created and detach when it is destroyed. A hidden tab stays attached
  without a size.
- The pane reports the size that fits it, but draws the shared grid. These are separate values:
  a pane must never report the shared grid as its own size, or the terminal could not grow back.
- When the shared grid is smaller than the pane, the terminal sits at the top left. The free space
  below or beside it says "Sized for another device".
- A backend that doesn't know `TERMINAL_ATTACH` gets today's behaviour.

### Mobile: the terminal screen

Opening a CLI session, on the iPhone screen or in the iPad pane, shows:

```text
┌──────────────────────────────┐
│ ‹  claude · fix login    ··· │   header as for chats
├──────────────────────────────┤
│ > fix the login redirect     │
│ ● Reading src/auth.ts        │
│                              │
│ ╭──────────────────────────╮ │
│ │ >                        │ │
│ ╰──────────────────────────╯ │
├──────────────────────────────┤
│ esc ctrl alt tab ⇧tab ⇧⏎ ↑ … │   key bar, scrolls sideways
│           keyboard           │
└──────────────────────────────┘
```

- **Opening** doesn't raise the keyboard, so there is room to read. Tapping the terminal or the
  keyboard button raises it.
- **Size:** the visible area above the key bar and keyboard sets the grid. Showing the keyboard
  changes the row count once, after the animation.
- **Key bar:** esc, ctrl, cmd or alt by host platform, tab, shift+tab, newline, arrows, `~ | / -`,
  paste, and hide keyboard. Shift+tab and newline are additions to t3code's bar: Claude Code uses
  both all the time. Newline sends what Shift+Enter sends on the desktop. t3code's "clear" is
  dropped, because Taskflow has no such operation.
- **Hardware keyboards** work, including ctrl combinations and arrows.
- **Scrolling:** a swipe moves through scrollback, or goes to the app when it tracks the mouse or
  uses the alternate screen.
- **Paste** is one bracketed paste when the app has turned that mode on, so a multi-line prompt
  arrives whole. t3code doesn't do this, so its paste code needs changing.
- **Copy:** a long press opens Select Text and Paste.
- **Look:** JetBrains Mono and the machine's terminal colours, following theme changes live. The
  default size is 12 pt, about 54 columns on an iPhone 15 Pro. The session menu has A− and A+, saved
  on the device.
- **Session menu:** text size, rename, close. Closing asks first and names the session: "This stops
  Claude", or "This stops the shell and anything running in it". A chat that goes into the
  30-day history says so; a shell doesn't.

### Mobile: connection behaviour

- The app attaches when the terminal is on screen, and detaches when the owner leaves it, a sheet
  replaces it, or the app goes to the background. The existing background grace period gives the
  detach time to go out. iOS "inactive" moments, such as opening Control Center, don't detach.
- On return it attaches again and restores from a snapshot. While reconnecting, the last screen
  stays visible with the "Reconnecting…" banner, and typing is disabled rather than queued.
- The snapshot, gap and resync logic is shared with the desktop by moving `createTerminalAttachment`
  into a shared package. It is not written a second time.

### Mobile: interrupted, ended and new sessions

- An interrupted session shows its saved output read-only with **Resume** and **Close**, as chats do.
  - That output was written for the desktop's width, and the log doesn't record it. Each log line
    therefore starts recording the grid it was printed at.
  - The backend replays the log at those grids, narrows the result to the phone's width and sends
    that screen, so long lines wrap instead of garbling.
  - Logs from before this change are replayed at 120 columns. Only the end of a long log is kept, so
    an old full-screen picture can come out with lines in the wrong place.
  - A resumed session starts from the same rendering, so its older output stays readable.
- A session that ends while open stays on screen with its exit line until the owner leaves it. The
  backend removes it from the list at once, as today.
- **Chats** can restore and delete closed terminal chats. They are marked "Desktop only" today
  because the app couldn't open them. Some terminal chats can't be restored; those say why, as on
  the desktop.
- **New session** gains a Chat / Terminal choice for agents, starting at Chat as today, and a
  **Shell** tile. An agent without SDK support can be started as a terminal. Today the sheet is
  skipped when only one agent can be started; that shortcut goes, because there is always a choice
  now.
- "terminal" stays as the tag on CLI rows in the sidebar.

### Porting

- Source: `pingdotgg/t3code@9b5a8d8c6ef00f06512358235f32dc091738a057` (MIT). Main parts:
  `apps/mobile/modules/t3-terminal/ios`, `NativeTerminalSurface.tsx`, and
  `packages/client-runtime/src/mobileTerminalInput.ts` with the write-chunking helpers it imports.
  Its Effect-based session code is not ported; Taskflow's attachment logic replaces it.
- Ported files carry the usual header. `THIRD_PARTY_LICENSES.md` gains Ghostty (MIT) and the new
  t3code files.
- The module becomes `taskflow-terminal`, next to the app's other native modules.
- The `libghostty-vt` 1.0.2 framework (26 MB with the simulator slice) is not committed. A script
  downloads the official release, verifies its checksum, and runs before a native build.
- The iOS minimum stays at 18.0. Simulator builds are Apple silicon only.

## Risks to settle first

1. **The native module builds and renders inside this app.** Prove it on the simulator and the
   iPhone, in Debug and Release, before building the screens. If it fails, come back to the owner
   with the web view option.
2. **Our snapshots render correctly in Ghostty.** They come from xterm's serializer. Check Claude
   Code, Codex in full screen, and a shell with coloured output, CJK and emoji.
3. **Query replies with the Mac locked.** Confirm that an app asking for the cursor position gets
   exactly one answer with the desktop visible, hidden, and locked, and none late after unlocking.
4. **Resizing a busy agent.** Attach and detach the phone while Claude and Codex are printing, and
   check the desktop afterwards.

## Done when

- On the iPhone and iPad, the owner can open a running Claude CLI session, read it, answer a prompt,
  paste a multi-line message, and leave. The desktop is back at its own size right after that.
- Locking the phone restores the desktop size at once. Losing signal restores it within about 35
  seconds.
- A phone with one terminal open receives no other terminal's output.
- Starting a shell and a CLI agent, resuming an interrupted one, closing one, and restoring it from
  Chats all work from the app.
- Existing desktop, TUI and SDK chat behaviour is unchanged except for the shared size.

## Left to the builder

- Where the attachment service lives, and the exact message and type names.
- How bracketed-paste state reaches the paste code: from Ghostty's terminal state or the backend.
- Coalescing of quick size changes, and output batching into the native view.
- Layout details of the key bar, within the app's current style.
- Arrow keys in application cursor mode, if a tested app needs them.
