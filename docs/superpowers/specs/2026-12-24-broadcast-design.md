# Broadcast (TSK-78)

Status: approved by the owner on 2026-12-24.

## Why

With 20 agents running at once, telling all of them the same thing means opening 20 chats. The owner wants to say it once: "stop and save your state", "use that machine from now on".

## Goals

- One message, in the owner's own words, to every visible, running SDK chat on the current machine.
- Desktop: opened from the app menu. iOS: from the "…" menu on the main screen. No new icons in the UI.

It fails if a chat silently misses the message, or if a chat gets it twice.

## Not included

- CLI (terminal) agents.
- Several machines at once.
- Ready-made texts, images, choosing which chats get it, a history of broadcasts.
- Stopping agents by force. The message asks; the agent acts on it.
- The TUI and `taskflow-cli`.

## Approaches

- **A. The backend sends it. Picked by the owner.** The app makes one request with the text, and the backend passes it to each chat. The rules live in one place for desktop and iOS, and a phone that loses its connection right after sending changes nothing. A phone connected to an older backend can't broadcast until that machine is updated.
- **B. Each app sends it to every chat.** No backend change, but the rules exist twice, and a lost connection leaves some chats without the message.

## Who gets it

Every running SDK chat the owner can see in the app: Master workspace, projects, tasks and subtasks, flow steps included.

Left out (owner's decision):

- Scheduled runs and other background chats. The schedule will run again.
- Chats started by another chat that is still running. That chat gets the message and passes it on.

A visible chat gets it when its starter doesn't: the starter has closed (a chain of sessions, where each one starts the next and closes itself), or it is a scheduled run. Nobody would pass the message on. (Builder's call.)

Closed chats and chats that aren't running get nothing. Chats that are still starting, such as right after Taskflow restarted, don't get it either, but the result names them.

## When a chat gets it

| The chat is | What happens |
|---|---|
| idle | the message starts a new turn at once |
| working, Claude or Codex | it goes into the current turn |
| working, any other agent (such as Antigravity) | it goes first in the queue and is sent when the turn ends |
| waiting for the owner's approval or answer | it goes first in the queue and is sent when that turn ends |
| working with a paused queue, when it can't go into the current turn (another agent, or a request is open) | it goes first in that queue and waits until the owner resumes it; the result names the chat |
| idle with a paused queue | it is sent at once; the older queued messages stay paused |

- The text is sent word for word, with nothing added.
- While Taskflow waits to restart, messages are held as usual and go out afterwards.
- One chat that fails doesn't stop the others.
- While an earlier broadcast still waits in a chat's queue, a later one goes behind it, so the chat gets them in order. A paused queue doesn't hold back the later one.
- A message that waits for the end of a turn is held, like any queued message, if that turn fails or the owner stops it. It is then visible in that chat's queue.

## Which machine

Desktop: the machine the window works as, local or remote. When more than one machine is attached, the menu item is disabled. iOS: the connected machine.

## What it looks like

Desktop: "Broadcast…" in the Taskflow menu, after "Schedules". iOS: "Broadcast" in the "…" menu, disabled without a connection.

```
Broadcast
To all 20 chats on Mac Studio

┌──────────────────────────────────┐
│ Stop what you're doing and save  │
│ your state in the handoff.       │
└──────────────────────────────────┘
                   [Cancel]  [Send]
```

After sending, the same dialog says what happened:

```
Sent to 17 chats.
3 will get it when their current turn ends.
```

If some failed, it lists them by name. If the whole request fails, the text stays in the field. When no chats are running, it says so and Send is disabled.

## Left to the builder

Names, the request's shape, how the menu item learns that several machines are attached, and tests.
