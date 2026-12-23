# Section 6: verification

Use a sandbox backend (see `handoff.md`), never the owner's running one. Run one simulator at a time. Fix what fails with a failing test first.

- [ ] **6.1 Suites.** Backend suite, UI, TUI, shared, mobile-core and mobile tests, typecheck, lint, `bun fmt --check` on changed files.
- [ ] **6.2 Real agents on the iPhone** with a desktop window open on the same session, for Claude, Codex and a shell, and any other signed-in agent:
  - read, answer a prompt, switch mode with shift+tab, paste three lines as one message, interrupt with esc
  - attach and detach five times while it prints; the desktop screen is intact afterwards
  - restart the backend: the session comes back, or shows its saved output with Resume
- [ ] **6.3 Giving the size back.** Measure on the desktop: leaving the screen and locking the phone restore it within a second. With the phone's network cut (sandbox: stop its proxy), within 35 seconds plus one check.
- [ ] **6.4 Query replies.** A script asks for the cursor position 50 times and counts answers, with the phone attached and the desktop window visible, minimised and covered: exactly one each time. Repeat without the phone, with the desktop visible. Locking the Mac needs the owner: list it for them.
- [ ] **6.5 Data.** With `yes` running in terminal B and terminal A open on the phone, the phone's socket receives nothing of B.
- [ ] **6.6 iPad.** Pane and tabs, hardware keys (ctrl+c, arrows, esc, ⌘V), rotation, text size kept after a relaunch.
- [ ] **6.7 Mixed versions.** The new desktop UI against a backend built from `6369f437`: terminals work as before. The new app against it: the "Update Taskflow…" message. Today's app against the new backend: chats work.
- [ ] **6.8 Final review** of the whole branch by Sol, in two halves (backend, desktop and TUI; mobile and native). Then the handoff, TaskTray to **In review**, simulators off, build products and clones deleted.

**Owner checks to list in the handoff:** the TestFlight build, a real drive on mobile data, and a session with the Mac locked. Merge, version bump and TestFlight upload are the owner's call.
