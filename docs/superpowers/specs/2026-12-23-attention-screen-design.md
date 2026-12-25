# Attention screen (TSK-65)

Status: approved by the owner on 2026-12-23.

## Why

Chats that wait on the owner are spread over projects and tasks. The owner wants one flat list of them, like t3code's main sidebar, but for attention only: history is already in the workspaces, and working and idle chats are on the main screen.

## Goals

- iOS (iPhone and iPad): a main tab that lists every chat waiting on the owner.
- Desktop: an icon next to the notifications bell, with a similar popup.
- Both show the same chats, in the same order, for the same reasons.

## Not included

- CLI sessions, on either surface (owner's decision).
- Working and idle chats, and history.
- Answering a request from the list: a row opens the chat. (Changed 2026-12-25, TSK-93: an approval has Deny and Allow once in its row. Plans and questions still open the chat.)
- A "mark all as seen" button, push notifications and an app icon badge.
- The TUI.

It fails if the list disagrees with the status dots, or if a row stays after the chat was dealt with.

## Approaches

- **A. Each app builds the list; the backend adds a "waiting since" time. Picked by the owner.** It uses the status data both apps already have, and one shared function picks and sorts.
- **B. Apps only.** Smallest change, but without times the list can't show or sort by how long a chat has waited.
- **C. The backend sends a finished list.** The same facts would arrive twice and could disagree with the dots, and desktop would still merge lists from several machines.

## What is in the list

An SDK chat is listed when its display status (`displaySessionStatus`) is:

| Group | When | Reason shown | Leaves the list |
|---|---|---|---|
| 1. Needs an answer | open requests (`input`) | needs approval / has a question / plan ready / needs input | when the last request is answered |
| 2. Finished | an outcome nobody has seen (`attention`) | your turn | when the chat is viewed on any device |

- Group 1 comes first. Within a group, the newest is on top. Chats without a time go last in their group.
- A failed turn also says "your turn", as in the sidebar today. The status messages don't tell the two apart.
- Only chats in workspaces the app can open are listed: on iOS, projects, top-level active tasks and the Master workspace (the same rule as the alert banners; Master since the phone can open it, TSK-58); on desktop, also subtasks, with Master from the primary machine.

## Waiting since (backend)

- Open requests: the `createdAt` of the oldest open request.
- Finished: the moment the outcome was recorded.
- Both are sent as optional fields on the existing status and pending-request events, and in the `SDK_PENDING_REQUESTS_LIST` response, so a reconnect restores them.
- The handoff during an app update already carries "unread"; it now carries the time too.
- An older backend sends no times. The apps then show the row without one.

## iOS

```
Attention
Mac Studio

●  Fix login redirect             12m
   Taskflow / Auth cleanup
   needs approval
●  Export to CSV                   3m
   Usage Tray
   your turn

[Projects] [Attention ②] [Limits] [Settings]
```

- Second tab. The app still starts on Projects.
- The tab shows a count of all listed chats, and none at zero. The native tab bar gets a badge for this, so a new TestFlight build is needed.
- A row has the status dot, agent icon, chat name, project and task, reason and time.
- iPhone: a tap opens the chat, and Back returns to the Attention tab.
- iPad: a tap opens the chat in the pane beside the list, and the Attention tab stays selected. A finished chat then leaves the list, because it is being viewed.
- Empty: "Nothing needs you right now."
- While disconnected, the last list stays and the header says "Reconnecting…", as on Limits.

## Desktop

- A button right after the bell in the sidebar's bottom toolbar, hidden when nothing waits, like its neighbours. It stays while its popup is open.
- The badge shows the count.
- The popup has the notifications popup's size and position, with the same rows as iOS. A click opens the chat and closes the popup.
- It covers all attached machines. Rows name the machine only when the list holds chats from more than one.

## Shared code

- `packages/shared`: picking and sorting, the reason text (moved out of mobile's `sessionRowLabel`) and the short time text (`12m`), which desktop's `formatRelativeTime` then uses.
- Desktop's store starts keeping the kind of the oldest open request, which it now drops.

## Calls made here, open to correction

- The icon is a chat bubble with an exclamation mark, on both surfaces, from the Pen icon pipeline.
- Badges use the warning colour, like the pending counts on the agent badges.
- Subtask chats are not listed on iOS, because its sidebar can't open them.

## Checks

- Unit tests: picking, sorting, missing times, reason text; the backend's times across a request opening, being answered, a finished turn, a visit and an update handoff; both stores on events and on reconnect.
- By eye: iPhone and iPad simulator, and desktop, with a sandboxed backend.

## Left to the builder

Field names, how iPad opens a chat without switching to Projects (today every workspace target does), and file layout.
