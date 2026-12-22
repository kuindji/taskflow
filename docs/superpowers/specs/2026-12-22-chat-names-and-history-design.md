# Chat names and chat history

TaskTray: TSK-29.

Status: approved by the owner on 2026-12-22.

"My call" marks a choice the owner has not made. Everything else is the owner's request,
something the owner agreed to in conversation, or how the code works today.

## Why

The owner closes chats by accident, and sometimes has more questions after closing one.
Both need the same thing: get the chat back and keep talking. Today closing a chat deletes
its record, transcript and media, and most chats are called "Claude" or "Codex", so a list
of them would be useless without names.

## Goals

- Every chat gets a short generated name, shown on its tab.
- Each task and each project has a list of its closed chats.
- One click restores a closed chat, ready for the next message.
- Desktop, iPad and iPhone.

## Non-goals

- A transcript browser, or search inside transcripts.
- Chats closed before this ships. They are already deleted.
- One list across tasks or projects. History belongs to a task or a project.
- History for the master workspace (follows from the line above). Closing a chat there
  deletes it, as today.
- A history panel in the TUI, and `taskflow-cli` commands for history (my call). Chats closed
  from either still go into history, because they use the same close path.

## What would make it a failure

- A generated name replacing one the owner typed.
- A closed chat showing up as a tab in an app that has not been updated.
- A restored chat that looks alive but has lost its conversation without saying so.
- Closed chats piling up on disk with nothing to remove them.

## Approaches

**Where closed chats are kept**

1. Mark them closed inside the task's `sessions` list. Least new storage, but older iPhone
   apps and other machines would show closed chats as tabs.
2. A separate history per task or project. Closing moves the chat there, restoring moves it
   back. Older apps notice nothing. Cleanup, archiving and deleting have to cover a second
   list. **Picked by the owner.**
3. Store nothing and list the conversations each agent saved itself. Shows older chats, but
   there are six formats, no names, and no reliable link to a task.

**How the iPhone reaches it**

1. Swipe left on a task or project row to reveal a "Chats" button. Works when the task has no
   open chats. **Picked by the owner.**
2. Swipe in from the right edge of a chat. Needs an open chat, and competes with code blocks
   that scroll sideways.

## Names

A new headless built-in action, "Generate chat name", next to "Generate task title". It is
editable in Settings like the others, has one variable, `{{message}}`, and defaults to the same
agent and model as the task title (Claude, Haiku). The default prompt asks for 3–7 words.

- A chat is named once, from the first message that contains text. Attachments alone don't
  count (my call). Long messages are shortened before they are sent to the naming agent.
- A name the owner typed always wins, including one typed while the name is being generated.
  `SESSION_RENAME` is that signal, whichever app sent it.
- A chat that starts with a name keeps it, and nothing is generated (my call): flow steps use
  their action's name, and an explicit label from `taskflow-cli` or an action stays.
- A default label can't be recognised by its text, because it may include the account name.
  Record where a label came from. Chats that are already open when this ships have no such
  record, so they keep the name they have (my call).
- If the naming agent fails, use the start of the first message (my call).
- Names reach every client through the existing owner-updated broadcasts.

**SDK chats:** the backend already has the first message.

**Terminal chats:** Taskflow doesn't see typed messages. If the chat was launched with a prompt,
use that. Otherwise read the first user message from the agent's own conversation, found through
`nativeSessionId`. Some agents write the file only after the first message or reply, so retry
when the chat's status changes rather than polling constantly. If it can't be read, the default
label stays.

**Finding the conversation of a terminal chat.** Naming and restoring both depend on
`nativeSessionId`. Claude and Pi have it from launch. For Codex, OpenCode, Kimi and Antigravity,
the backend searches for 15 seconds after launch and then gives up, so a chat whose first message
comes later never gets an id. This is part of the work (my call):

- Keep looking while the chat has no id, when its status changes, and once more when it closes.
- Ignore conversations that existed before launch or belong to another chat.
- If more than one conversation could match, or another chat in the same folder could have
  written the only one, don't guess. Restoring someone else's
  conversation is worse than not restoring.
- In Claude, `/clear` and `/resume` switch to another conversation inside the same chat. Restore
  must bring back the one that was on screen, so follow the switch. Claude's `UserPromptSubmit`
  hook reports the conversation and the message, `SessionStart` reports a `/resume`. After a
  `/clear` with nothing sent since, the earlier conversation is restored: the new one is empty. For the other agents,
  restoring the conversation the chat started with is an accepted limit.

**Tab length:** labels are cut at 24 characters with an ellipsis, for every tab type including
browser, editor and markdown tabs, on desktop and iPad. The desktop tooltip shows the full name;
where a tab already has a path tooltip, show the name and the path. The stored name is never cut.
Renaming edits the full name. The cutting rule is shared code. The TUI's tab labels use it too
(my call), since names will now be longer than "Claude".

## History

**What goes in**

- SDK and terminal agent chats, however they end: closed from any app, closed by an agent, or
  the agent exiting by itself.
- Interrupted chats that the owner closes instead of resuming.
- Not shells, editors, the remote agent session, or chats where nothing was ever sent.
- Not scheduled runs or other internal runs (my call). They have no tab or session record today,
  and a frequent schedule would bury the owner's own chats.
- For a terminal chat, "something was sent" means it was launched with a prompt or Enter was
  pressed in it. The "working" status can't be used: start-up output sets it too. Chats from
  before this ships don't have this record; keep them (my call): a dead row is better than a
  lost chat.

**What is kept:** everything needed to resume (session record, `nativeSessionId`, cwd, agent
options, agent home folder), the name, the time it was closed, and for SDK chats the transcript
and media. For terminal chats the output log is not kept (my call): the agent redraws its
conversation on resume. Messages still queued in an SDK chat come back paused, as after a restart,
and are never sent by themselves. Unsent drafts are not kept.

**How long:** 30 days after closing. Restoring takes the chat out; closing it again starts a new
30 days. Expiry is checked at start-up and at least daily, since the app runs for weeks.

**Owners**

- Deleting a task or project deletes its history, including that of subtasks.
- Archiving a task closes its chats into history. The history can be used again after
  unarchiving. Expiry still applies while archived.
- A chat moved to another task belongs to that task's history when it is closed.

**Storage constraints**

- At start-up, a Taskflow version that doesn't know about history deletes any log in its own
  `session-logs` folder that no session refers to. Closed transcripts must therefore live outside
  `session-logs`, so going back to an older version doesn't erase them.
- Media is kept per instance. This instance's own media sweep must know about closed chats.
- An entry belongs to the instance that created it, like sessions do. An instance lists,
  restores and expires only its own. Tasks are shared between instances: when one archives a
  task, the others move their own chats into history at their next start. Deleting a task or
  project deletes its history in all of them.
- History is not part of the task or project payloads. Clients ask for it, and are told when an
  owner's history changes.
- The move into history must survive a crash at any point: the chat ends up in the open list or
  in history, never lost and never in both after the next start-up.

## Restore

Restoring puts the chat back in its task or project under the same session id, then runs the
existing resume. It appears as a tab with the same name and becomes the active one.

- If the agent was working when the chat was closed, that turn stays cut off.
- A restored flow step is an ordinary chat. It doesn't rejoin the flow.
- Two devices restoring the same chat at once: one restore happens, and both end up on that chat.
- Restore is refused while the owner is archived or being removed.

**When it can't be continued** (the agent deleted the conversation, the folder is gone, or no
`nativeSessionId` was ever found):

- SDK chat: opens read-only with its saved transcript and the reason. This is what an
  interrupted chat already shows. Closing it returns it to history without restarting its
  30 days (my call).
- Terminal chat: stays in history, marked "Can't be restored" with the reason.
- Check that the conversation still exists before starting the agent, where that is possible: Pi
  opens an empty chat without saying so when its file is gone.
- Claude deletes conversations after 30 days by default, counted from their last activity, so a
  chat can become unrestorable shortly before it expires.

## Desktop

```
 +--------------------------+
 | Chats              [ x ] |
 | [ Filter…              ] |
 | Today                    |
 |  ◆ Fix flaky login test  |
 |    closed 11:42          |
 | Yesterday                |
 |  ◇ Compare queue options |
 |    closed 17:05          |
 +--------------------------+
```

- A "Chats" button joins Explorer, Search and Wiki in the workspace header, with its own Pen
  icon. The panel uses the same slot, and only one of the four is open at a time. It is not
  called "History" because the header already has a History button for git commits.
- Closed chats of the current task or project, newest first, grouped by day, with the agent's
  icon and local 24-hour times. The filter matches names.
- Click restores. A row menu has "Delete", which asks first and removes the chat for good.
- Rows can be reached and restored by keyboard, like the other panels in that slot.
- ⌘⇧T (Ctrl+Shift+T elsewhere), "Reopen Closed Chat" in the menu next to Close Tab: restores the
  last closed chat of the current task or project. Pressing it again goes one further back.
- States: loading, empty ("Chats you close appear here for 30 days."), machine offline, and a
  machine whose Taskflow is too old ("Update Taskflow on this machine to see closed chats.").

## iPad

- A "Chats" icon in the workspace header, on the right, beside the "…" button. It toggles a
  panel on the right side with the same list.
- When the window is too narrow for sidebar, chat and panel together, the panel slides over
  the chat instead of squeezing it (my call).
- The open chat keeps its draft and scroll position while the panel opens and closes.
- In a narrow Split View the app switches to its iPhone layout, which has no workspace header.
  There, Chats is reached as on iPhone (my call).

## iPhone

- Swiping left on a task or project row reveals a "Chats" button, which opens the list as its
  own screen. The swipe must not get in the way of vertical scrolling. The same action is
  available to VoiceOver.
- "Chats" is also an item in the chat's "…" menu, for that chat's task or project.
- Tapping a chat restores it and opens it.

**Both:** terminal chats are listed but marked "Desktop only", because the mobile app can't open
them. Deleting asks first. The new requests go through the mobile policy, with the same checks as
resuming and closing: pairing active, owner active, and SDK chats only for restoring. Deleting is
allowed for SDK chats only (my call).

## Order of work

1. Backend: storage, close, restore, expiry, requests.
2. Backend: finding terminal conversations, then names.
3. Desktop: panel, shortcut, tab length.
4. iPad and iPhone.
5. Verification.

The branch `task/main-tabs-and-usage-limits` (TSK-32, TSK-33) rewrites the mobile home screen,
sidebar and header chrome, and also touches the desktop sidebar toolbar and `ui-store`. Start
step 4 after it is merged.

All protocol changes are additive. `PROTOCOL_VERSION` and `MOBILE_PROTOCOL_VERSION` stay as
they are.

## Checks

- Unit tests: what goes into history and what doesn't, the crash points of the move, restore
  success and each failure, simultaneous restores, expiry, archive and delete,
  the instance rule, naming order (typed name wins), first-message reading per agent against
  recorded files, late and ambiguous conversation ids, the cutting rule, and the mobile policy.
- By hand on this Mac: close and restore a real chat of each installed agent, SDK and terminal,
  including a terminal chat whose first message comes a minute after launch, and Claude after
  `/clear`.
- An older build started on the same data folder leaves closed transcripts alone.
- Simulator: iPhone swipe; iPad panel in landscape, portrait and Split View; light and dark.

## Left to the builder

Message and type names, file layout and format, exact spacing, which Pen icon, the width at
which the iPad panel slides over, how the swipe is built, and how long messages are shortened.
