# Section 6: verification

Use a sandbox backend (see `handoff.md`), never the owner's running one. Run one simulator at a time. Fix what fails with a failing test first.

- [ ] **6.1 Suites.** Backend suite, UI, TUI, shared, mobile-core and mobile tests, typecheck, lint, `bun fmt --check` on changed files.
- [ ] **6.2 Real agents on the iPhone** with a desktop window open on the same session, for Claude, Codex and a shell, and any other signed-in agent:
  - read, answer a prompt, switch mode with shift+tab, paste three lines as one message, interrupt with esc
  - attach and detach five times while it prints; the desktop screen is intact afterwards
  - restart the backend: the session comes back, or shows its saved output with Resume
- [ ] **6.3 Giving the size back.** Measure on the desktop: leaving the screen and locking the phone restore it within a second. With the phone's network cut (sandbox: stop its proxy), within 35 seconds plus one check.
- [ ] **6.4 Query replies.** A script asks for the cursor position and the background colour 50 times and counts answers: exactly one each time.
  - Phone attached; desktop window visible, minimised and covered. Then the phone leaves and the script runs again; then a session no phone has touched, desktop visible.
  - Codex started from the phone with no desktop window open.
  - **With the owner, part of acceptance:** they lock the Mac, the script runs with the phone attached, the phone leaves, they unlock. One answer each, and nothing typed into the shell after the unlock.
- [ ] **6.5 Data.** With `yes` running in terminal B and terminal A open on the phone, the phone's socket receives nothing of B.
- [ ] **6.6 iPad.** Pane and tabs, hardware keys (ctrl+c, arrows, esc, ⌘V), rotation, text size kept after a relaunch.
- [ ] **6.7 Mixed versions.** The new desktop UI against a backend built from `6369f437`: terminals work as before. The new app against it: the "Update Taskflow…" message in the terminal, New session and Chats, and SDK chats work. Today's app against the new backend: chats work. A desktop UI built from `6369f437` beside the phone on the new backend: 6.4's script still gets one answer, and the desktop has its size back when the phone leaves. Its picture may be wrong while the phone shows the terminal.
- [ ] **6.8 Final review** of the whole branch by Neon, in two halves (backend, desktop and TUI; mobile and native). Then the handoff, TaskTray to **In review**, simulators off, build products and clones deleted.

**Owner checks to list in the handoff:** the TestFlight build and real use on mobile data. Merge, version bump and TestFlight upload are the owner's call.
