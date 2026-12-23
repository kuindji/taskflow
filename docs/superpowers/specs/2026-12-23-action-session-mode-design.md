# CLI or SDK for actions, flows and schedules, and actions on the phone

TSK-62 and TSK-55. Approved by the owner on 2026-12-23, in chat.

## Intent

Saved actions, flow steps and schedules always run as terminals. The owner works mostly in SDK
chats, also from the phone, and wants to choose per item, then start actions from the phone.

## Decided

- Actions, inline flow steps and schedules get a **Session mode**: Default, CLI or SDK. Default
  follows the machine's setting. A flow step or schedule that uses a saved action takes that
  action's mode.
- Everything already saved stays CLI until it is changed. Shell items have no mode.
- **Scheduled SDK runs are as invisible as CLI ones while they run**: no tab, no tray status, no
  alerts, nothing on the phone. When a run ends, its chat is in the project's closed chats.
- Flow chats are visible, like flow terminals. They can report completion, are closed properly
  and stay part of their flow after a restart.
- `taskflow-cli action run` and the TUI follow the saved mode. The built-in Commit action stays CLI.
- The phone's New session sheet lists the workspace's actions. Tapping one starts it as a chat,
  even when it is saved as CLI.

## Not now

Shell actions, flows and schedules on the phone. A mode for built-in actions or agent commands.

## Approaches

1. **A mode on each item (picked).** Nothing saved changes, and each item can differ.
2. One global switch. Less work, but it changes every existing schedule at once.
3. A choice at launch only. Useless for schedules and flows, which nobody launches by hand.

For the hidden runs: a flag on the session record, dropped by the backend's one visibility filter
(picked), or no record at all, like CLI runs. Without a record there is no transcript owner, so
the chat could not go into history.

## Calls made while writing this down

- `sessionMode?: SessionMode | "default"`. Absent means CLI, which is what keeps old items as they
  are. The editors and `schedule create` / `action create` write `"default"` for new items.
- A mode the agent can't do (Pi has no SDK) runs as CLI instead of failing.
- A hidden run that asks for approval waits unseen until its timeout, exactly like a CLI run does.
- If Taskflow stops during a hidden run, the chat goes into closed chats at the next start (unless
  nothing was sent yet), and
  the schedule shows "Previous run did not complete", as today.
- A scheduled chat restored from history is an ordinary, visible chat.
- The phone skips the New session sheet when only one agent is in the toolbar. In a workspace
  that has actions it shows the sheet, or the actions could never be reached.
