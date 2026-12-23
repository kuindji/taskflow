# Section 4: check it in the running app

Never bring an app to the front: the owner is typing elsewhere. Drive a headless browser, or the renderer's debug port. Never use the owner's real Taskflow data.

- [ ] Run the whole type check, lint (see the handoff for lint in worktrees), `bun fmt --check` on changed files, and the UI and session-ui tests file by file. Compare failures with the branch point before calling one pre-existing.
- [ ] Start a sandboxed backend and the UI in a headless browser (recipe in the handoff). Seed a project, tasks, an action, a flow and a schedule. Register a dev server only if the owner is meant to open it.
- [ ] In **Baby Sleep** and **Journal Light**, take screenshots of each item below, look at them, and compare against the spec tables:
  - task, project and file context menus, with the Run submenu open, and a submenu that opens to the left near the window edge
  - the new-session dropdown, machines menu, a select list, the notification popover, a tooltip
  - **every** dialog: go through `rg -l "DialogContent"` and tick each file off in the handoff. For one that can't be reached in the sandbox, render it on its own page.
  - Settings (every section), Appearance, Schedules, Flows
- [ ] Repeat one menu and one dialog in **Gruvbox Dark**, **Nordic** and **Posterpole**. The main button's text colour is corrected there, so check that it looks intended.
- [ ] Long text and small window (Review focus 5): at 900×600, open New Task, Commit, and Trust Host Key with long values. Nothing is clipped, and the footer stays reachable.
- [ ] Motion: read computed `animation-duration` on an opening menu, submenu, select list, dialog and backdrop, and on the `[data-exit-ghost]` copy of each as it closes, and compare with the spec. Repeat with `prefers-reduced-motion: reduce` emulated: no movement, fade only.
- [ ] The copy must be invisible as a copy: slow the exit to 2 seconds through injected CSS and compare a closing menu, a scrolled dialog, Settings and a dialog with typed text against the open state. No jump in position, size, scroll or text. No copy may appear while something stays open.
- [ ] Behaviour (Review focus 1 and 2): right-click the same row twice quickly; pick an item that opens a dialog and one that opens a terminal and type at once; press Enter twice quickly on a row; Escape and Tab straight after closing a menu inside the Schedules window.
- [ ] In a sandboxed Electron dev build, open a browser tab, then close a menu and a dialog over it. Capture frames during the fade: the page must not cover the menu. If Electron can't be driven without taking focus, leave this to the owner and say so.
- [ ] Fix what you find, with a failing test first where one is possible. Get the fixes reviewed.
- [ ] Clean up: stop the servers, delete the sandbox, screenshots, build output and `/tmp/tf-preview`.
- [ ] Finish: TaskTray TSK-54 to `in-review` with a handoff there, Taskflow log entry, and a memory note with the status.
