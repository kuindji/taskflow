# iOS Push Notifications Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The iPhone or iPad says when an agent needs a permission or has a question, also with the app closed, with a per-chat override that chained chats inherit.

**Architecture:** The backend decides and sends straight to Apple's push service with a key the owner enters in desktop Settings. The phone registers its device token and switches with its pairing record. One shared rule decides whether a chat notifies; the backend uses it for pushes and the phone for its in-app banner. The override lives on `SessionRef` and is copied when a session starts another.

**Tech Stack:** Bun 1.5 (`node:http2`, `node:crypto`, `/usr/bin/security`), TypeScript, React + Tailwind (desktop), React Native 0.88 + Expo 58, `expo-notifications`, `expo-application`.

**Spec:** [2026-12-23-ios-push-notifications-design.md](../specs/2026-12-23-ios-push-notifications-design.md). Read it with the section you are on.

**Task:** TaskTray TSK-60.

## Sections

| # | File | Delivers | Depends on |
|---|---|---|---|
| 1 | [01-chat-setting.md](2026-12-23-ios-push-notifications/01-chat-setting.md) | Shared rule and wording, the setting on a chat, inheritance | none |
| 2 | [02-push-key-and-apns.md](2026-12-23-ios-push-notifications/02-push-key-and-apns.md) | Key in the Keychain, signed requests to Apple | none |
| 3 | [03-registration-and-sending.md](2026-12-23-ios-push-notifications/03-registration-and-sending.md) | Phone registration, when and what to send, desktop requests | 1, 2 |
| 4 | [04-desktop.md](2026-12-23-ios-push-notifications/04-desktop.md) | Push key settings, override in session options | 1, 3 |
| 5 | [05-phone-settings-and-banner.md](2026-12-23-ios-push-notifications/05-phone-settings-and-banner.md) | Phone switches, banner rules, override in session options | 1 |
| 6 | [06-phone-push.md](2026-12-23-ios-push-notifications/06-phone-push.md) | Permission, registration, taps, status line | 3, 5 |
| 7 | [07-verification.md](2026-12-23-ios-push-notifications/07-verification.md) | Whole-branch review, simulator, iPhone with the owner's key | 1–6 |

How sessions run and hand over: [chain.md](2026-12-23-ios-push-notifications/chain.md).

State and facts for the next session: [handoff.md](2026-12-23-ios-push-notifications/handoff.md).

## Global Constraints

- "Show notifications" is off by default; "Permissions and questions" on; "Finished or waiting for you" off. A stored "Show notifications" choice is kept.
- `Default | On | Off` per chat. On and Off beat "Show notifications"; the kind switches always apply. A plan counts as a permission.
- Notification text: agent name and workspace title only. Never a command, question or other chat content.
- The push key never appears in a log, a settings file, an API response, a process argument or a build. No environment variables for it.
- Delays: 2 s for a request, 5 s for a finished turn. Expiry: 1 hour. One notification per chat.
- Sending never blocks, delays or fails a chat.
- Additive protocol change only: do not bump `PROTOCOL_VERSION`, `MOBILE_PROTOCOL_VERSION` or `MOBILE_PROTOCOL_MIN_SUPPORTED`.
- iOS deployment target stays 18.0. New dependencies: `expo-notifications` and `expo-application` only.
- Repo rules: `bun` only, no `as any`, no disabled lint rules, no exports nobody uses, no co-author lines in commits, stage files by name. Work on the branch `task/work-on-tsk-60`. `bun.lock` has an unrelated change: commit it only in Section 6, with the new dependencies.
- Formatting: `bun fmt <your paths>` only.

## Review Focus

1. A task without a title: its description, which can be the prompt, must not reach Apple. Pinned in 1.1 and 3.3.
2. A chat that is still starting starts another one: the new chat gets the value the starter inherited. Pinned in 1.3.
3. A request is answered, or its chat closed, during the delay: nothing is sent. Pinned in 3.3.
4. Apple is unreachable or slow: the chat goes on, and nothing piles up. Pinned in 2.2 and 3.3.
5. Someone taps a notification while the app is closed, or for a machine that was removed or can't be reached: the app opens without crashing and says so. Pinned in 6.3.
6. The phone is paired again, or its pairing is revoked: one notification or none, never two. Pinned in 3.1.
