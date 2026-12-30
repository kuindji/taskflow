# Chat List View On The Main Screen: Design (TSK-114)

The owner approved this from an interactive mockup on 2026-12-30: three-line rows, headings on.

## Why

The main screen lists projects and tasks. To find the chat that needs an answer, or the one still running, the owner has to look through them. The chat view lists the open chats themselves, the most urgent first, as t3code does.

## What it is

The main screen has two views: **projects** (as today) and **chats**. It is in the desktop sidebar and in the phone app (iPhone and iPad).

**The switch**
- Phone: one round button right beside "…". Its icon shows the view it switches to. In the chat view a "+" button is to its left, so the switch doesn't move.
- Desktop: one segmented button, projects and chats, beside a "+" button. In both views the "+" opens a menu: New chat, New task, New project. Both fit beside the macOS traffic lights at the narrowest sidebar.
- Each device remembers its own choice. It isn't a synced setting.
- On the phone the first tab is called "Chats" in the chat view.

**The list**
- Every open agent session, as a chat or in a terminal. No shells, no editors.
- Groups, in this order, each with a heading and a count, empty ones left out: Needs you, Your turn, Unsent answers, Working, Idle, Interrupted.
- In a group the newest chat is first, by its creation time.
- A row has three lines:
  1. status dot, agent icon, chat name, age (time since creation)
  2. project / task
  3. branch, and the state in words
- The branch is the task's own when it has a worktree, else the project's current branch. A subtask in a worktree has its parent's. Without a known branch, and for Master Workspace, only the state is there.
- An approval can be answered in the row (Deny / Allow once), with the same component as the Attention list. The Attention list stays.
- Desktop, with chats of several machines: "Machine · Project / Task". Chats of a machine that isn't connected aren't listed.
- A tap or click opens the chat. On two panes and on desktop the open chat is highlighted.

**New chat**
- Project and Task selectors, then the agent. "No task" starts it in the project. Master Workspace is in the project list where the phone or desktop can use it.
- It opens on the selected workspace, else on that of the newest chat, else on the first project.
- No Shell in this one, because a shell wouldn't show in the list. The sheet in the projects view stays as it is.

## Approaches

1. **A second view over the same data (picked).** The rows come from what the sidebar and the Attention list already read, and one shared function groups and sorts them for both apps. Small, and nothing changes on the backend.
2. **A list built by the backend.** One order for every client, but a new message type and events for data the clients already have.
3. **Turn the Attention list into this list.** Less UI, but then there is no short list of what waits on the owner, and on desktop it is a popover, not a view.

## Not in it

Search, filters, pinning, choosing the row's contents, closing a chat from the list, chats of several machines on the phone (it connects to one).
