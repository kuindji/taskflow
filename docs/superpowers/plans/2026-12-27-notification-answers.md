# Notification Answers Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Approve or Deny an agent's command or plan from the notification itself, on a locked iPhone, iPad or Apple Watch, without opening Taskflow (TSK-101, part 2).

**Architecture:** The backend marks a push for an answerable request with a notification category, and takes the answer on one new HTTP route for paired phones. A small native module on the phone registers the category, handles its two buttons in Swift, reads the machine from the Keychain and posts the answer. When the answer doesn't arrive, it posts a local notification.

**Tech Stack:** Bun, TypeScript, Expo 58 modules (Swift), `UserNotifications`, `URLSession`.

**Spec:** The owner's decisions and the facts below. There is no separate spec.

## Sections

In this order. State is in [handoff.md](2026-12-27-notification-answers/handoff.md).

1. [Backend: category and route](2026-12-27-notification-answers/1-backend.md)
2. [Phone: answering natively](2026-12-27-notification-answers/2-phone.md)

## Decided by the owner (2026-12-27)

- Fewest taps wins. The notification doesn't have to show the command.
- The buttons work while the phone is locked, so anyone holding the phone could approve. The watch needs this too.
- Commands and plans get buttons. Questions, key requests and "finished" don't.

## Which requests get buttons

An open `approval` with `requestKind` `command`, `file_change`, `file_read`, `tool` or `plan`, that offers both `allow_once` and `deny`, and whose details weren't cut. One rule in the backend decides it twice: when the push is sent and when the answer comes in.

Left out on purpose:
- Codex asking for more permissions (`requestKind` `permission`): it grants more than one command.
- A Kimi plan with three choices. It is a question in Taskflow (approve, revise, reject and exit), so "Deny" would have no clear meaning. Its notification says there is a question, as today.

## Global Constraints

- Buttons: **Approve** sends `allow_once`, **Deny** sends `deny`. Never `allow_session` or `allow_always`.
- The text stays agent name and workspace title only. No command, plan or question goes through Apple.
- Names, exact in both sections: category `taskflow.request`, actions `taskflow.approve` and `taskflow.deny`, route `POST /api/mobile/requests/answer`.
- Additive only: don't bump `PROTOCOL_VERSION`, `MOBILE_PROTOCOL_VERSION` or `MOBILE_PROTOCOL_MIN_SUPPORTED`. An older phone build shows the notification without buttons. A newer phone with an older Mac gets no category, so no buttons.
- iOS deployment target stays 18.0. No new dependency.
- The pairing token never appears in a log, a notification or an error text, and goes only to the saved machine's own origin: redirects are refused.
- `bun` only, no `as any`, no disabled lint rules, no exports nobody uses, no co-author line in commits, `bun fmt <paths>` only. Work on `main`.

## Facts that shape it

- `NotificationCenterManager` (expo-notifications) calls iOS's completion handler right after its delegates return, and React Native starts in `SceneDelegate`, so a background launch may never run JS. The answer is therefore sent in Swift, under a `UIApplication` background task (about 30 s).
- The saved machines are one Keychain item (`taskflow.machines.v1`, service `app:no-auth`) that is readable only while unlocked. It becomes readable after the first unlock since a restart, still on this device only.
- `SdkSessionManager.respondRequest` already checks the pairing, whether the phone may see the chat, that the request is still open, and that its details weren't cut. The route adds only the rule above, because `respondRequest` also takes answers to questions.
- iOS shows the buttons only once the app has registered the category, so Taskflow must be opened once after the phone update. Opening it also changes the Keychain item.

## Review Focus

1. The request was answered on the Mac, or its turn ended, before the button is pressed: nothing else is approved, and the phone says it is no longer waiting. Pinned in 1.2 and 2.2.
2. The answer arrived but its reply was lost: the retry must not approve anything new, and the text must not claim that it failed. Pinned in 1.2 and 2.2.
3. A request whose details were cut can't be approved from the phone, so it must not get buttons that always fail. Pinned in 1.1.
4. The Mac or Tailscale accepts the connection and never answers: the phone still says so before iOS suspends the app. Pinned in 2.2.
5. The app is open, or alive in the background, when a button is pressed: one answer, and the tap handler doesn't open the chat. Pinned in 2.2.
