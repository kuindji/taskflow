# Section 4: Desktop hand check and final review

**Goal:** Prove the desktop behaviour against a real backend from this branch, then have Sol review the whole feature.

## Tasks

### Task 1: Desktop check

- [ ] Run a dev backend sandbox and the desktop renderer from this branch (handoff "Facts"; follow the "No focus stealing" rule: drive through the debug port, capture by window id, never activate the app).
- [ ] With one SDK session and one CLI session in a task:
  1. The SDK turn finishes while another tab is active → the SDK tab, the task row and the project dot show amber attention.
  2. Switch to the SDK tab → the dot clears. Reload the renderer → it stays cleared (the backend holds "seen").
  3. The SDK turn finishes while its tab is active and the window is focused → no lasting dot.
  4. An SDK approval request → `info` dot plus the pending count. Viewing it keeps the dot. Approving it moves the dot to working, and it clears when the viewed turn finishes.
  5. The CLI tab still goes attention after 3 s of quiet output and clears on focus (unchanged).
  6. Tray: attention for case 4, working after the approval, idle once the viewed turn finishes.
  7. With the window unfocused (another app's window in front, without activating Taskflow), let an SDK turn finish on the active tab → the dot stays. Focus returns → it clears.
- [ ] Record the results and screenshot paths in `handoff.md`. Stop the sandbox.

### Task 2: Final review

- [ ] Sol review over the feature range (`codex exec review --base <commit before Section 1> -c sandbox_mode=read-only -m gpt-6.2-sol`, per the codex-review skill). Verify each finding, fix, and re-run the touched tests.
- [ ] Update TaskTray TSK-22: a log entry per commit, the handoff, and `in-review`. Do not mark it done.
