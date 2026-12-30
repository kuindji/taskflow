# Chat List View: Implementation Plan (TSK-114)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The main screen can list the open chats by urgency instead of projects, on desktop and phone.

**Architecture:** `packages/shared/src/utils/chat-list.ts` decides a chat's group, its words and the order. Each app builds rows from the data its Attention list already reads, and draws them in its own row component. The chosen view is stored on the device.

**Tech Stack:** Bun, TypeScript, React + Zustand (desktop), React Native (phone).

**Spec:** `docs/superpowers/specs/2026-12-30-chat-list-view-design.md`

## Sections

Read this index, the spec and that one file.

1. [Shared order and groups](2026-12-30-chat-list-view/01-shared.md)
2. [Phone](2026-12-30-chat-list-view/02-phone.md)
3. [Desktop](2026-12-30-chat-list-view/03-desktop.md)

2 and 3 each need 1, and not each other.

## Global Constraints

- `bun` only. No `as any`. No export that nothing uses. Don't disable lint rules. No Co-Authored-By in commits.
- Commit on `main`, by task, staging your own files by path. Don't push.
- Texts: "Needs you", "Your turn", "Unsent answers", "Working", "Idle", "Interrupted"; "Show chats", "Show projects"; "New chat"; "No task"; "No open chats."
- State in words: `attentionReasonText` for the first three groups, then "working", "starting", "idle", "interrupted".
- Zustand: select single fields with stable defaults.
- Format only your own files (`bun fmt <paths>`). Run tests from the repo root, UI and phone component tests one file at a time.
- Desktop: the whole sidebar drags the window, so everything in it that takes the mouse needs `[-webkit-app-region:no-drag]`: the top bar's buttons, and each chat row with its approval buttons.
- A row with an approval says what is asked: "needs approval · <title>", as the Attention rows do. A request can have a title and nothing else.
- A chat can start in a task whose worktree is `disabled` or `ready` (`getWorktreeState`), never in a `pending` or `failed` one: there an agent in a terminal would run in the project's checkout.
- Never bring an app to the front while testing.

## Accepted

- Subtasks' chats are in the desktop list and not in the phone's: the phone shows subtasks nowhere, its Attention list included.
- While archived projects or archived tasks are shown on desktop, the sidebar shows projects, whatever the stored view is.

## Review Focus

Each line has its test in the section named.

1. An agent in a terminal has no attention record, only a status: finished, it is under Your turn, not Idle (section 1).
2. A chat changes group while the owner is about to press Allow once: the press must not answer another chat's request (sections 2, 3; `useSettledList`).
3. The project is changed in New chat after a failed start: "Try again" starts in the new place, not the old one (section 2).
4. The list is empty because nothing has loaded, or the machine is unreachable: it doesn't say "No open chats." (section 2).
5. Two machines each have a project of the same name: rows and the selectors tell them apart (section 3).
