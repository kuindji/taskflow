# TSK-58: the master workspace in the iOS app

## Context

The iPhone/iPad app is how the owner controls their computer when away from it. Today a paired phone is kept out of the master workspace: the backend refuses every master request and the app never shows it. The owner wants the phone to start an agent there, and to see, open, resume and close its sessions.

Stays as it is: pairing, unpairing cutting access at once, SDK-only control from the phone (terminal sessions show status only), and the ban on `cwd`, `shell`, `editorId`, `filePath` and `line` in a phone's launch.

Not included: moving sessions from the phone, flows, chat history for master (the desktop has none either), limits on what a phone-started agent may do.

## What the owner will see

```
 MacBook ⌄                      (•••)
 ● Connected
 [▭] Master Workspace              <- new, always first
     (claude ●) (codex)
  ⌄  taskflow (main)
       TSK-58 …
```

- **iPhone:** a tap expands it, with session rows and "New session", like a project.
- **iPad:** a tap selects it, with tabs and "+" in the right pane.
- Alerts for master sessions read "claude in Master Workspace needs approval" and open the session.
- No "Chats" button or swipe there, because master keeps no closed chats. Its close confirmation says the chat can't be restored, instead of "You can restore it from Chats for 30 days".
- The row is hidden in the "archived projects" list, and on a machine whose Taskflow is too old to offer master.

## Approach

Master becomes a third kind of owner next to task and project, checked by the same code. `MOBILE_PROTOCOL_VERSION` stays 1: `checkMobileProtocol` would turn a bump into "backend-outdated" and lock a new app out of an older desktop. The app instead recognises the older desktop's refusal of `MASTER_SESSIONS_LIST`. An older app ignores the new broadcast.

## Sections

Each of the first three is one commit, tests first.

| # | File |
|---|---|
| 1 | [Backend](2026-12-23-mobile-master-workspace/01-backend.md) |
| 2 | [App data](2026-12-23-mobile-master-workspace/02-app-data.md) |
| 3 | [App UI](2026-12-23-mobile-master-workspace/03-app-ui.md) |
| 4 | [Verification](2026-12-23-mobile-master-workspace/04-verification.md) |

State for the next session: [handoff.md](2026-12-23-mobile-master-workspace/handoff.md).

## Known and left alone

- When the desktop moves a chat, its old place updates just before its new one, so an open chat can flash "ended" on the iPhone, and the iPad doesn't follow it to its new place. Moves between tasks and projects already do this.
- If the desktop moves a chat to master while the phone's close confirmation is open, the text shown is the old one.
- A media download already streaming when a phone is unpaired runs to its end. This is so for every session today, and has its own task, TSK-68.
