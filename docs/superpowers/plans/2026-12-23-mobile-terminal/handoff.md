# Handoff

## Status

- Spec approved by the owner on 2026-12-23 (`21495eaf`).
- Plan written 2026-12-23, base `6369f437`. Approved by the owner on 2026-12-23, to run as chained Taskflow sessions.
- Codex reviewed it three times; every finding was fixed in the plan or is an accepted limit below. The main change since the first draft: once a phone has used a terminal, the backend answers its queries, instead of the phone. The spec says the same now.

**Next step:** Section 1, `01-native-module.md`.

Update this file at the end of each section: what is done, commit hashes, anything that differs from the plan.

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
- **Devices:** see the owner's global instructions for agent-device. iPhone 15 Pro `00008130-001E1D611ABA001C`, iPad Pro `00008112-001615A90CA3C01E`. A locked phone refuses installs; `install-device.ts --generic` builds without it.
