# Broadcast Implementation Plan (TSK-78)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The owner writes one message and every visible, running SDK chat on the current machine gets it.

**Architecture:** One WS request carries the text. A small backend service picks the chats and hands the text to `SdkSessionManager.sendPrompt` with a new `ahead` option. Desktop (dialog) and iOS (sheet) are thin clients that share the result texts.

**Tech Stack:** Bun, TypeScript, React + Zustand (desktop), Electron menu, React Native (iOS).

**Spec:** `docs/superpowers/specs/2026-12-24-broadcast-design.md`

## Sections

Each file is the handoff for its section. Read this index, the spec and that one file.

1. [Backend](2026-12-24-broadcast/01-backend.md)
2. [Desktop](2026-12-24-broadcast/02-desktop.md)
3. [Phone](2026-12-24-broadcast/03-phone.md)

Order: 1, then 2 and 3 in either order.

## Global Constraints

- `bun` only. No `as any`. No export that nothing uses. No Co-Authored-By in commits.
- Reviews are done by a separate Opus agent, not by Codex (owner's decision for this task).
- SDK chats only. The text goes out word for word.
- Menu labels: desktop "Broadcast…", phone "Broadcast".
- Oxlint ignores worktrees: lint with a copy of `.oxlintrc.json` without the `**/.worktrees/` line. Format only your own files with `bun fmt <paths>`.
- Run UI and phone component tests one file at a time (`mock.module` leaks across files).
- Never bring an app to the front while testing.

## Accepted

- The memory of a `broadcastId` ends with the backend. If Taskflow restarts between the send and the reply, sending again delivers a second time.
- A remote the owner keeps attached disables Broadcast while it is offline too.

## Review Focus

Each line has its test in the section named.

1. The reply is lost and the owner presses Send again: no chat gets the message twice (section 1: `broadcastId`; sections 2 and 3: the id is kept until the text changes).
2. One chat never confirms: the others are still reported, within the clients' 30 s request limit (section 1).
3. A chat finishes its turn between the choice "steer or queue" and the send: it still gets the message, once (section 1).
4. Chats that can't take it now (a paused queue, still starting after a restart, a restart wait): the result says so instead of leaving them out (section 1).
5. A second machine is attached while the dialog is open: Send is disabled (section 2).
