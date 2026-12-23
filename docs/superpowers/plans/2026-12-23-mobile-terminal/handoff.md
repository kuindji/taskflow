# Handoff

## Status

- Spec approved by the owner on 2026-12-23 (`21495eaf`).
- Plan written 2026-12-23, base `6369f437`. Approved by the owner on 2026-12-23, to run as chained Taskflow sessions.
- Codex reviewed it three times; every finding was fixed in the plan or is an accepted limit below. The main change since the first draft: once a phone has used a terminal, the backend answers its queries, instead of the phone. The spec says the same now.

**Next step:** Section 2, `02-shared-size.md`.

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

## Roles

Set by the owner on 2026-12-23: Opus implements, Neon reviews. See `chain.md`.

## Facts

- **Sizes today:** `TERMINAL_RESIZE` from any client resizes the PTY at once. Desktop panes send `term.cols/rows`, so once xterm draws the shared grid that value is no longer the pane's own size.
- **Desktop parsing stops when hidden:** `TimeBudgetedWriter` writes in `requestAnimationFrame`, and the main window keeps background throttling. That is why the desktop can't be the one that answers queries. When the window comes back it parses the backlog and answers old queries late.
- **The backend's headless xterm answers queries through `onData`**, which nobody listens to today: cursor, status, device attributes, mode and setting. Not colours. The desktop's xterm answers the same ones plus colours, and neither answers kitty keyboard queries.
- **xterm cuts the cursor's line when it narrows** instead of wrapping it. A fresh line at the bottom before the resize avoids it.
- **Accepted limits, not to be fixed:** modes lost with the start of a long log; F3 with a modifier on an older desktop; an older desktop drawing wrong beside a phone; no focus reports from the phone; a task archived by another instance; a slow phone missing the very last output of a process that ends; a size changed and changed back with no output in between isn't in the log; a read that finished just as its session moved to master still arrives.
- **Two layers refuse phones:** `ws/mobile-policy.ts`, and `assertMobileChatAccess` and `closeClientSession` in `session-lifecycle.ts`.
- **Session log lines** are `{ sequence, data }`; readers skip fields they don't know. Reads take the last 256 KB.
- **`SESSION_CREATE` with type `shell`** needs a `shell` path today. Phones don't send one.
- **t3code's view** clamps the shared grid to what fits (`VTTerminalViewport.resize`), which ours must not, and already handles wheel reports, DEC 1007 and synchronized output.
- **Dev sandbox:** `TASKFLOW_CONFIG_DIR=<scratch>`, `TASKFLOW_DEV=1`, `TASKFLOW_DEV_PORT=<port>`, `TASKFLOW_PORT_FILE=<scratch>/port.txt`; seed with `packages/mobile/scripts/dev-seed.ts`, pair with `dev-pair.ts`. The UI in a browser needs `VITE_BACKEND_TOKEN` (line 2 of the port file) and `TASKFLOW_UI_ORIGINS` on the backend. Metro started with nohup doesn't hot-reload: relaunch the app after edits.
- **The iPhone 15 Pro fits 53 columns at 12 pt**, not 54: the cell width is rounded up to whole pixels.
- **`TerminalGrid`** is in `packages/shared/src/types/ws.ts`; `TerminalResizePayload` extends it.
- **Terminal probe:** `EXPO_PUBLIC_PROBE=terminal`. Record fixtures with `bun packages/backend/scripts/record-terminal-fixture.ts <name>`. Never type blind into an agent: Codex's start-up menu begins with "Update now".
- **Opening the dev build:** launch it with `--initialUrl http://<host>:<port>` (`simctl launch` or `devicectl device process launch`). A `taskflow://` link can open another Taskflow app on the same simulator. Build with `APP_VARIANT=development`, also for Release, or it replaces the TestFlight app.
- **The iPhone is shared with other agents:** look at `agent-device session list` before launching anything on it.
- **Devices:** see the owner's global instructions for agent-device. iPhone 15 Pro `00008130-001E1D611ABA001C`, iPad Pro `00008112-001615A90CA3C01E`. A locked phone refuses installs; `install-device.ts --generic` builds without it.
