# iOS notifications when an agent needs you

TaskTray: TSK-60.

Status: approved by the owner on 2026-12-23.

"My call" marks a choice the owner has not made; everything else is the owner's
request, something they agreed to, or how the code works today.

## Why

The owner leaves agents running and wants the iPhone or iPad to say when one is blocked
on them. Today the app only shows a banner while it is open, and that banner also fires
when an agent merely ended a turn, which is often too early to be useful.

## Goals

- A system notification on the phone when an agent asks for permission or has a question,
  with the app closed or the phone locked.
- Off by default.
- "Finished or waiting for you" is a separate kind, off by default.
- Any one chat can be switched on or off regardless of the global setting, and chats it
  starts follow it. The owner's example: everything off, one chat on, and its whole chain
  notifies.
- No server of ours, and no key in the repo or in any build.

## Non-goals

- A relay server. It is needed only if the owner's iPhone build goes to other people.
- Environment variables for the key. The owner chose Settings only.
- Desktop or TUI notifications, Android, badges on the app icon, answering an approval from
  the notification, Live Activities.
- Permission and question alerts for CLI sessions. Taskflow only learns that a CLI session
  needs attention, not why.
- Encrypting the notification text.

## What would make it a failure

- Notifying about an agent that is still working, or about a chat that is switched off.
- A chained chat going silent although the chat that started it is on.
- The push key ending up in a log, a settings file, an API response or a build.
- A push problem delaying or breaking the approval itself.

## Approaches

1. **The Mac sends straight to Apple's push service (APNs).** Works with the app closed.
   Needs a push key from the Apple developer account that signs the app. **Picked by the
   owner, with everyone bringing their own key.**
2. Local notifications raised by the app. No key, but iOS suspends the app about 30 seconds
   after it leaves the screen, so a chain's later alerts would never arrive.
3. A relay server holding one key. Works for everyone, but it is a server to run.
4. Web push. No Apple key, but iOS allows it only for pages added to the Home Screen, which
   would mean a second icon.

Checked: Bun 1.5 reaches APNs over HTTP/2 with `node:http2` (a dummy request got Apple's
`403 MissingProviderToken`).

## What the owner sees

### Phone, Settings tab

```
NOTIFICATIONS
  Show notifications              off
  Permissions and questions       on     (shown when the first is on, or any chat is on)
  Finished or waiting for you     off
  <status line>
```

- One set of switches covers the in-app banner and system notifications. A plan waiting for
  approval counts as a permission.
- A device that never touched "Show notifications" goes from on to off with this update. A
  stored choice is kept.
- The status line says what stops alerts from arriving when the app is closed: no push key on
  this machine, notifications denied in iOS Settings (with a button that opens them), or the
  last send failed. Otherwise it says alerts arrive when the app is closed.

### Session options, phone and desktop

`Notifications: Default | On | Off`, in the existing "Session options" sheet and popover.

- Default follows the phone's "Show notifications".
- On and Off win over it. The kind switches still apply, so On means permissions and
  questions unless "Finished" is also on.
- On the desktop it shows only while Mobile Access is enabled (my call).
- SDK chats only, since those are the ones that can report a permission or a question.

### Desktop, Settings → Mobile Access → Push key

- Choose the `.p8` file, enter the key ID and team ID, save. Then it shows the key ID, the
  team ID, Replace and Remove. The key itself is never shown again.
- "Send test" sends a notification to every registered phone and shows Apple's answer
  (my call: without it a wrong ID is only discovered when an alert goes missing).
- A short hint says where Apple creates the key and that it needs a paid developer account.
- macOS only (my call), since the key lives in the Keychain. Elsewhere the row says so.

### The notification

- Text: "Claude needs approval in Work on TSK-60". Today's banner says "claude in Work on TSK-60
  needs approval"; it changes to match (my call). The text never contains the command, the
  question or any chat content, because it passes through Apple. A task without a title is
  called "an untitled task", not by its description as in the sidebar.
- A chat has at most one notification on the phone; a newer one replaces it (my call).
- A tap opens the chat, switching to its machine first if the phone was on another one.
- While the app is open, an alert the in-app banner already showed doesn't show again. One it
  missed, such as from another paired machine or during a reconnect, still shows as a system
  notification (my call: it would be lost otherwise).

## How it works

### The setting on a chat

- `SessionRef` gains an optional `notifications: "on" | "off"`; absent means default. It
  reaches the phone and desktop with the task and project lists they already load.
- A new message sets it. The phone may send it for chats it may already control.
- It survives resume, restore from history, a move to another task, and a backend restart.
  A resume builds a new `SessionRef`, for CLI sessions as well as SDK chats, so it must be
  carried over in both places, and a change made during the resume must not be lost.

### Chained chats

- When a session is created by another session, the new one copies the starter's value at that
  moment. Later changes to the starter don't reach chats already running.
- SDK chats are identified by their agent token, as today (`startedBySessionId`).
- CLI sessions send `X-Taskflow-Session-Id`. That header is used for this copy only, never for
  permissions, so SDK → CLI → SDK chains keep the setting.
- A CLI starter that has already closed is looked up in chat history. If it can't be found, the
  new chat gets the default. A closed SDK starter can't start sessions at all, as today.
- An agent that runs an action (`taskflow-cli action run`) is the starter of that session too.
  That route doesn't pass the starter on today.
- Sessions started by the owner, a flow or a schedule get the default.

### What the phone tells the Mac

- After connecting, and whenever something changes, the phone sends its APNs device token,
  bundle ID, development or production, and its three switches. The Mac stores them with that
  phone's pairing record, so revoking or expiry removes them.
- One registration per device token: pairing the same phone again replaces the old one.
- A phone paired with several machines registers with each one when it connects to it. A switch
  changed while connected to machine A reaches machine B at the next connection to B. Known
  limitation, accepted because the app holds one connection at a time.
- The payload carries an ID that lets the phone find the machine it came from.
- iOS permission is asked when "Show notifications" is turned on, or when the phone sees a chat
  set to On and has not asked yet.

### When the Mac sends

For each registered phone: the chat's own value, else the phone's switch; then the kind.

- **Permission or question:** when the request opens. If it is answered within 2 seconds,
  nothing is sent (my call).
- **Finished or waiting:** when an SDK chat's status becomes `attention` because of an unseen
  outcome. That already excludes turns the owner stopped and chats waiting for background work
  (TSK-51, TSK-59). If someone views the chat within 5 seconds, nothing is sent (my call).
- Nothing is sent while Mobile Access is off, and an outcome restored after a backend restart is
  not sent again.
- Only chats the phone is allowed to see. Subtask chats are excluded, as in the banner today.
- Sending never blocks or fails the chat. A failed send is retried once if Apple allows it
  or the network failed, and only if the alert is still wanted; then it is logged and shown in the phone's status line.
- An alert expires after an hour if the phone can't be reached (my call).
- When Apple says a token is no longer valid, it is dropped until the phone registers again.

### The in-app banner

The existing detector (`packages/mobile/src/lib/alert-detector.ts`) keeps its rules for noticing
events. It gains the kind switches and the chat's own value. CLI sessions keep their "is waiting
for you" banner, under the "Finished or waiting" switch.

The wording and the rule for whether a chat notifies are shared code, used by both the Mac and
the phone, so the two can't disagree.

### The key

- Stored in the login Keychain through `/usr/bin/security`, with the secret passed on stdin
  rather than as an argument. Key ID and team ID are stored with it.
- The phone can ask whether a key is set, and nothing more. Setting, removing and testing are
  refused for phones, like the other Mobile Access administration.
- The signing token is made from the key and reused for between 20 and 60 minutes, as Apple
  requires.

### The iPhone build

- `expo-notifications` for the permission, the device token and taps, with its config plugin.
  Remote notifications on, background ones off. It uses Apple's token directly, not Expo's
  push service.
- The push capability is new, so it needs a new TestFlight build. The owner creates the key at
  developer.apple.com, for the team that signs the app.

## Older versions

- An older phone app never registers, so it gets no pushes and keeps its current banner.
- A newer phone app on an older Mac: the registration fails quietly, and the status line says
  the Mac needs an update. The mobile protocol's minimum version stays the same.

## Checks

- Automated: the notify rule for every combination of phone switch, chat value and kind; the
  copy on create through SDK and CLI starters; the value surviving resume, restore, move and
  restart; the send delays; Apple's error answers against a fake APNs server; the key never
  appearing in logs or responses.
- On a real iPhone, with the owner's key: a permission alert with the phone locked; everything
  off with one chat on and a chat it starts; Off on one chat with everything else on; a tap from
  a closed app; a tap for another machine; no double alert while the app is open; an alert
  from another machine while the app is open.

## Left to the builder

Message names, file layout, the exact wording of the status line and hints, and how the phone
maps the payload's ID to a saved machine.
