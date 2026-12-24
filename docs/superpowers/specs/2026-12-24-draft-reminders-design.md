# Unsent answers: follow across devices, listed in Attention

Status: approved by the owner on 2026-12-24. Builds on the attention screen (TSK-65, `2026-12-23-attention-screen-design.md`).

## Why

The owner starts an answer in a chat, switches to something else and forgets it. Opening a finished chat marks it as seen, so it leaves the Attention list before the answer is sent. The unsent text also stays on the device where it was typed.

## Goals

- A chat with an unsent answer is listed in Attention on desktop, iPhone and iPad until the text is sent or cleared.
- The text follows: started on the Mac, it can be finished on the phone, and the other way round.
- The reminder also works when the owner walks away without switching chats.

## Not included

- Images, edits of queued messages, and text typed inside a question card or a key card. They stay on their device, as today.
- CLI sessions, the TUI, and push notifications for unsent answers.

It fails if typed text gets lost, if sent text comes back, or if a row stays after the text was sent or cleared.

## Approaches

- **A. Save while typing. Picked by the owner.** The backend keeps one text per chat; apps send changes at each pause in typing. Works when the owner just walks away.
- **B. Save when leaving the chat.** Less traffic, but nothing is saved or listed when the owner walks away from an open chat.
- **C. Store the text in the task and project files.** Ruled out: every pause in typing would rewrite them.

## When a chat is listed

| What happens | The row |
|---|---|
| The owner leaves the chat: another tab or workspace, Back on the phone, the phone app goes to the background, the window closes | appears at once |
| No typing for a minute, chat still open | appears, also on the device that shows the chat |
| Typing again, on any device | goes away; the two rules above start over |
| The chat is opened, nothing typed | stays |
| Text sent or cleared | goes away for good |

- Switching from Taskflow to another Mac app is not leaving the chat; the one-minute rule covers it.
- The backend decides this and counts the minute, so it works with the app closed or the phone locked. After a backend restart it is worked out again from the time of the last edit.
- Leaving counts only from the device that made the last edit: the phone going to the background doesn't list a chat that is being typed in on the Mac. If that device loses its connection, the one-minute rule covers it. A pane that is only reconnecting hasn't been left.
- An edit sent late, after a reconnect, keeps the time it was made and doesn't count as typing now.
- Text of only spaces or line breaks is kept but not listed.
- As today, only SDK chats in workspaces the app can open are listed. New: an interrupted chat is listed if it has an unsent answer, and only for that reason. Chats are interrupted after Taskflow was quit and reopened, and the reminder must survive that. Such a chat has no input, so it shows the unsent text above its Resume button, with Copy and Clear. This also covers chats that can't be resumed.

## The row

- Reason: "unsent answer". Time: since the last edit.
- One reason per chat. An open request comes first, then a finished turn, then the unsent answer. The groups are listed in that order, newest first within each.
- It counts in the badge.
- The row has a pencil from the Pen icon pipeline instead of a status dot, because the chat's own status doesn't change. Sidebar dots and row texts stay as they are.

```
●  Fix login redirect             12m
   Taskflow / Auth cleanup
   needs approval
✎  Export to CSV                   3m
   Usage Tray
   unsent answer
```

## How the text follows

**Backend.** One small file per chat, `chat-drafts/<instance>/<session>` in the data directory, included when that directory is moved. It holds the text, a revision that grows with every change, the time of the last edit, and whether the owner left the chat. An emptied draft keeps its revision. The draft also keeps, for each device, the last save and the last sent message it took, so a device that missed an answer learns what arrived and can't bring sent text back.

**Messages.** The apps can save a text, say that the owner left the chat, and load all drafts on connect, including those of interrupted chats. A save names the revision it was based on and carries its own id. The backend refuses a save that isn't based on the current revision and answers with the current text. Every change goes to all connected apps with the id of its save, so an app recognizes its own. Phones get only the chats they may open, and the new messages go on the phone's allowlist.

**In the apps.** Desktop and phone share the draft store in `packages/session-ui`, so the sync rules go there once. Each app keeps, next to the text, the last text and revision the backend confirmed.

- An edit is sent after a short pause, and at once on leaving.
- A text from another device replaces the local one only when the local one has no unsaved changes.
- Only an edit or a send empties a draft. A text that leaves the app's memory because a machine is detached or switched, or a chat is closed, is not an edit.
- Text, confirmed revision and confirmed text are stored together on the device. After a relaunch a confirmed text gives way to the backend's; an unconfirmed one is sent. The phone stores them by paired machine and chat, because its session keys change with each connection.

**Edited on two devices.** This applies when a device with unsaved changes learns of another device's change:

| The other device | What stays |
|---|---|
| changed the text | if one begins with the other, the longer one; otherwise both, the device's own first and the other below, so the cursor doesn't move |
| sent or cleared it | only what this device added after its last text that the backend has; if it changed that text itself, its whole text |

**Sending**

- The app drops its waiting save, sends no saves while its send is open, and names in the send request the draft's revision and any save still on its way. When the backend accepts the message, or keeps it in the queue after an uncertain delivery, it empties the draft if it is at that revision or that save, also when its copy was a few letters behind.
- If another device changed the draft since, the backend only takes the sent text off its beginning. A draft that doesn't begin with the sent text stays whole.
- Broadcasts and messages from agents or actions never empty a draft.
- The sending app applies the emptying when the answer to its send arrives, not before. The phone then still replaces its input, which keeps iOS from putting the sent text back.
- What was typed after pressing Send stays as the new draft. A send that clearly failed keeps the text.
- If the answer was lost, the app compares its message with the last one the backend took from this device, queued messages included, as soon as it is connected again and without the chat being opened. If the message arrived, it drops its copy; if not, it sends the text up as an unsent answer, so the chat is listed.

**Closing a chat** deletes its text, as today. Saves for a closed or closing chat are refused, the app then drops its copy, and a chat restored from history starts empty. Each draft has a random id that saves name too, so a save from before the closing can't land in the restored chat. At start the backend removes this machine's files of chats that no longer exist, but skips that when a project or task file can't be read.

## Existing drafts and older versions

- Drafts already stored on the desktop, which have no confirmed revision, are sent up on the first connect and are listed right away.
- An app connected to an older backend works as it does today, without errors on screen.
- An older phone app keeps its own text and doesn't show the new rows. A message it sends empties the draft if the two texts are equal, apart from spaces at the ends. No new mobile protocol version, because that would lock out older machines.

## Calls made here, open to correction

- A text over 100,000 characters is not synced or listed; it stays on its device. When a text grows past that, the older copy and its row go away on the other devices.
- The desktop saves to the machine the chat runs on, so chats on remote machines work the same way.

## Checks

- Unit tests: when a chat is listed, with a fake clock and across a backend restart; order and reason; a save on an old revision; an app's own save coming back; every case of the two-device table; send, failed send, lost answer, and typing on during a send; a send while another device's edit arrives; a relaunch with confirmed and unconfirmed text; close and restore; detaching a machine; an older backend; a phone that may not open the chat.
- By eye, with a sandboxed backend, desktop and a simulator together: start on one and finish on the other, in both directions; walk away for a minute; edit both while one is offline.

## Left to the builder

Message and field names, the length of the typing pause, file layout, and how the phone stores unconfirmed text.
