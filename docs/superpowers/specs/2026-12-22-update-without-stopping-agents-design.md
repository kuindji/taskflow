# Update Taskflow without stopping agents (TSK-23)

"The owner decided" marks what the owner said. "My call" marks what the author filled in; the owner can overrule it.

## Why

The owner runs about 15 agents at once and can't install a Taskflow update without stopping all of them. Afterwards each one has to be resumed by hand. A secondary reason is memory: Taskflow sometimes feels like it leaks and needs a restart.

Success: press Update with 15 chats working, do nothing else, and find all 15 carrying on in the new version.

## Goals

1. Update or restart Taskflow without cutting off a running chat turn, as long as the owner is willing to wait.
2. Every chat that was live comes back live, without a click.
3. Nothing the owner or an agent sent is lost, and nothing is sent twice.
4. The owner can stop waiting at any time, and the chats that get cut off continue by themselves.

## Non-goals

- Terminals: CLI agents, shells, and flow steps, which always run in a terminal. The owner decided to leave these out. They are interrupted and recovered as they are today.
- Keeping a turn running through the restart.
- Restarting only the backend. The whole app relaunches, which also clears Electron's memory.
- Finding the memory leak.
- Remote machines, the TUI, and backends not started by the desktop app. Only the local desktop app and its own backend restart. Sessions on attached remote machines are not touched and not waited for.
- Starting an update from the phone.

## Anti-goals

- An agent repeats work that already finished, or a message is delivered twice.
- Taskflow restarts and typed text or unsaved file edits disappear.
- A chat silently stays stopped. If one can't come back, the owner is told.
- An endless wait with no visible reason.

## Today

- The backend owns every agent process, so they all end with it. `prepareForShutdown` marks sessions `interrupted`; the owner resumes them one at a time (`resumeSession` in `session-lifecycle.ts`).
- Resume already restores a chat's history, model, permissions, mode and usage.
- Queued messages are saved in the chat log, but a resumed chat comes back with its queue on hold (`queueHeld`), on purpose.
- Update runs `quitAndInstall` (`electron/src/update-controller.ts`), which goes through the normal quit and `POST /api/system/shutdown`.
- Unsent drafts, attached images waiting to be sent, "finished, not read yet" marks, and unsaved edits in file tabs exist only in memory. Quitting doesn't check for unsaved edits.
- `queueHeld` has no recorded reason. It is set by Stop, by a failed or interrupted turn, and by every resume.
- Measured on 2026-12-22: all 20 live sessions were Claude chats. Across 66 logged turns the median was 1 minute, the 95th percentile 10 minutes, the longest 46. With 3-4 turns running at once, all of them finished within 10 minutes (14 samples, one machine, so only a rough guide).

## Approaches

- **A. Finish turns, relaunch, resume everything. Picked by the owner.** It covers every session type the owner uses now and builds on the existing resume. Costs: a wait, and background commands stop.
- **B. A plus a separate process that keeps terminals alive.** CLI agents and shells would never notice an update. It adds version compatibility between old and new processes and new Quit rules. The owner doesn't need terminals covered. A can grow into B later.
- **C. Old and new backends side by side.** Running turns would survive, but two versions would write the same data, and long-lived chats would stay on the old one.

## What the owner sees

### Starting

- The update dialog's button and the "Restart to Update" menu item both start the wait.
- A new app menu item, **Restart Taskflow…**, does the same without an update. It asks for confirmation first.
- If nothing is unfinished, Taskflow restarts straight away.

### Waiting

```
Updating when agents finish: 12 of 15 ready

  Fix login            working · 4 min
  Review PR            needs you
  API tests            background command
  notes.md             unsaved changes

  2 terminals will be interrupted. 1 dev server will stop.

  [Update now]   [Cancel]   [Hide]
```

- Clicking a row opens that chat. "Needs you" rows come first.
- **Hide** closes the dialog and the wait goes on. The sidebar's update button shows progress and reopens the dialog.
- **Cancel** ends the wait. Held messages are sent and held work starts.
- When the last one finishes, Taskflow restarts without asking again.
- A file with unsaved edits also holds the restart, on any machine, until it is saved or discarded (my call). Clicking its row opens it. Update now asks for confirmation if edits would be lost. Text typed into the New Task dialog or a terminal's Markdown input box is treated the same way.
- Taskflow doesn't restart within 10 seconds of a key press in its window, unless nothing was unfinished when the owner asked (my call).
- A request in progress, such as a git push or creating a worktree, is allowed to finish first. One that takes longer than a moment shows as a row.
- For the last few seconds the window is covered by "Restarting Taskflow…" and takes no input, so nothing typed can be lost (my call).
- While waiting, a chat's message box says that messages will be sent after the restart.

### After

- The window comes back with the same open sessions as after any relaunch, and chats turn live one after another.
- If all of them resumed, nothing pops up. Otherwise one notification names the chats that didn't, and each keeps today's Resume button.

## Behaviour

### What counts as unfinished

A chat is unfinished while any of these is true:

- a turn is running, or a message is being handed to the agent;
- it is waiting for an answer or approval;
- a background command or background subagent it started is still running. Dev servers don't count (rule below);
- it is still starting or resuming.

A scheduled run in progress also counts (my call), because it can't be resumed. Most have a timeout. One without can hold the wait until Update now.

**Dev servers (my call).** Nothing links a registered dev server to the background command that runs it. So each live dev server a chat has registered cancels out one of that chat's running background commands, and the chat is unfinished if any are left. An unregistered dev server therefore holds the wait and shows in the list. The dialog's "will stop" count covers only dev servers registered by chats, since only those stop with their chat.

Terminals and flow steps don't count. The dialog gives their number.

If a driver can't tell whether background work is running, it reports none. For Claude this is new work: `hasPendingBackgroundWork` in the driver is never cleared, so it can't be used. The SDK's `background_tasks_changed` message carries the full live set, and the driver ignores it today. For the other agents, use what the protocol offers and don't guess from process lists.

### While waiting

- Messages to any local chat are queued, including ones sent as "steer" and ones from the phone. "Send now" on a queued message is refused with a short reason. Answers, approvals and Stop work as usual, because they help a turn finish.
- When a turn ends, that chat's queue doesn't continue.
- A new chat, whether the owner or an agent starts it, opens normally with its first message queued. The owner's agents often finish by starting the next chat in a chain, so letting these run could make the wait endless.
- An agent that starts a held chat could wait for it forever. So the reply it gets says that Taskflow is about to restart, that the new chat starts afterwards, and that it should end its turn instead of waiting (my call).
- Schedules that come due don't start. They run after the restart, or after Cancel, through the existing overdue check.
- New terminals and flow steps start as usual and are interrupted with the rest.
- Pressing Quit during the wait is an ordinary quit: no automatic resume. If it comes in the last seconds, when the backend is already stopping for the restart, the restart finishes instead (my call).
- The backend owns the wait and the list, and tells the desktop app when it is ready. The desktop app owns installing and relaunching.

### Restarting

- Saving the list and stopping are one step. The backend saves it, checks once more that nothing is running, and stops itself. The desktop app installs or relaunches only after the backend has ended. A chat's own timer can't slip a turn in between, except in the last fraction of a second; that turn counts as cut off.
- Just before stopping, the backend writes a resume list to its own config folder. It is per instance and not in the data folder, which can be synced to another machine. For each live chat it records the session, whether it was cut off, whether its queue was on hold, whether it had an unread result, and which held chats it had started.
- A queue counts as on hold if Stop, a failed turn or an earlier resume put it on hold, before or during the wait. The wait itself and the cut-off by Update now don't count. Otherwise a message could be sent after the owner pressed Stop.
- Taskflow only restarts once the list is safely saved. If it can't be saved, the dialog says so and lets the owner try again or go on without resuming.
- The list is only written for Update or Restart. An ordinary Quit writes none and behaves as today, including when it installs a downloaded update.
- Unsent drafts and images waiting to be sent must survive the relaunch. This applies to every relaunch, not only this one, and to drafts for chats on remote machines (my call).
- If installing fails, the agents have already been stopped. Taskflow then opens again in the old version, resumes the chats as after any restart, says that the update couldn't be installed, and offers it again (my call).
- If the backend stops responding during the wait, the dialog says so and still offers Update now and Cancel.

### Resuming

- Once the backend is up and flows have been recovered, it resumes the listed chats a few at a time in the background. The limit is the builder's choice, set by the measurement below. Cut-off chats go first, then chats with queued messages, then the rest. Chats that had started held chats go last, so their message can say which of those are running.
- Each entry is marked as tried before its resume starts, so a crash can't cause a loop. A chat gets one automatic try. If Taskflow crashes during a try, that chat is named in the notification at the next start. A failed chat stays on the list until the notification is saved.
- **A chat that was cut off** gets one message before anything in its queue (the owner decided it should continue by itself):

  > Taskflow restarted and stopped you partway through. Background commands you had started were stopped too. Check whether your last step finished before repeating it, then continue. If you were waiting for an answer or approval, ask again.

  It appears in the chat as a sent message, so the owner can see why the agent moved.
- "Cut off" means that, when Taskflow stopped, a turn was running, an answer was awaited, or background work was still running after the turn. This includes a message handed to the agent that it hadn't confirmed, if the chat has had a turn before. In any case the message is kept in the queue on hold, and the notification asks the owner to check whether it arrived. A chat that was only starting or resuming is not cut off; it just resumes.
- **A chat that had started held chats** and is still open gets one short message: Taskflow has restarted, and which of the chats it started are now running. If it was also cut off, this is added to the continue message.
- **Any other chat** gets no message and stays idle.
- Then the queue continues in order, with two exceptions: a queue that was on hold stays on hold, and a message whose delivery is uncertain stays on hold for the owner, as today.
- A chat that never had a turn has no saved agent conversation to resume. It must come back as a fresh conversation under the same session, with its queued first message. Codex handles this today; Claude and the ACP agents are under risk 2.
- Claude chats can set their own timers (scheduled wake-ups and loops). They survive a resume (checked on 2026-12-22 with one repeating and one one-off timer).
- Unread marks come back.
- If the owner presses Resume before a chat's automatic turn comes, that chat is resumed right then, with the same message and queue rules. If the owner closes it, it is skipped.
- An agent can still control the chats it started, as before the restart.
- If Taskflow is restarted again before every chat was resumed, the remaining ones carry over.

## Parts

| Part | Job |
|---|---|
| Restart coordinator (new, backend) | Holds the wait state, builds the unfinished list, broadcasts changes, writes the resume list |
| `SdkSessionManager` | Reports unfinished chats, holds and releases sending, restores unread marks |
| SDK drivers | Report running background work |
| `SchedulerService` | Doesn't start due runs during a wait; reports runs in progress |
| Startup resumer (new, backend) | Reads the resume list, resumes chats, sends the continue message, reports failures |
| Update controller and app menu (Electron) | Wait before installing or relaunching; Update now; Cancel; Restart Taskflow |
| `UpdateDialog`, sidebar, composer (UI) | The waiting view, progress, queued-message hint, saved drafts |

Only the local desktop app offers the wait controls. The backend refuses them from phones and from chats. Terminal agents and attached remote machines use the same access token as the desktop app, so the backend can't tell them apart; for those, `taskflow-cli` and the remote interface simply don't offer the controls (my call).

## Risks to settle first

1. **Resuming many chats at once.** Untested. Measure resume time, memory and failures with 15 or more real Claude chats in a sandboxed backend before building the rest. This sets the limit above.
2. **Never-used chats.** Claude can't resume one ("No conversation found"), but starting it again with the same conversation ID works (checked on 2026-12-22). Check each ACP agent.
3. **Shutdown time.** Stopping 15-20 chats must fit the existing shutdown limits, or the limits must change for this path.

## Done when

- In a sandbox with at least 15 real chats (running, idle, waiting for an answer, with a background command, with a queue, with a queue on hold, with its own timer, having just started another chat, never used), Restart Taskflow brings them all back as described.
- The same run with Update now: each cut-off chat gets exactly one continue message.
- Cancel leaves every chat as if the wait had never happened.
- Typed text and attached images survive, and unsaved file edits hold the restart.
- A chat that can't resume is named in a notification, and the rest are unaffected.
- One real packaged update on macOS passes with chats running. Windows and Linux use the same path; say plainly if they weren't tested.

The first update to the version that contains this feature still stops all agents, because the old version installs it.

## Left to the builder

Message and file formats, module boundaries, the resume limit, exact wording and layout within the sketch, where drafts are stored, and how the wait is shown in the update state type.
