# Chat Names and Chat History Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give every agent chat a generated name, keep closed chats for 30 days per task or project, and restore one with a click on desktop, iPad and iPhone.

**Architecture:** Closing a chat moves its `SessionRef` and SDK transcript into a per-instance closed-chat store; restoring puts the ref back as `interrupted` and reserves the existing resume in the same queued step. A namer service runs a headless built-in action on the first user message and patches the label, which reaches clients through the existing owner broadcasts. Clients load history on request and refresh on one new broadcast.

**Tech Stack:** Bun, TypeScript, React + Tailwind + Zustand (desktop), Electron, React Native 0.88 + Expo 58 (mobile).

**Spec:** [2026-12-22-chat-names-and-history-design.md](../specs/2026-12-22-chat-names-and-history-design.md). Read it with the section you are on.

**Task:** TaskTray TSK-29.

## Sections

| # | File | Delivers | Depends on |
|---|---|---|---|
| 1a, 1b | [01-history-backend.md](2026-12-22-chat-names-and-history/01-history-backend.md) | Shared types, store, close, restore, expiry, requests, mobile access | none |
| 2 | [02-names-backend.md](2026-12-22-chat-names-and-history/02-names-backend.md) | Terminal conversation ids, first message, built-in action, namer | 1 |
| 3 | [03-desktop.md](2026-12-22-chat-names-and-history/03-desktop.md) | Tab length, Chats panel, Reopen Closed Chat | 1, 2 |
| 4 | [04-mobile.md](2026-12-22-chat-names-and-history/04-mobile.md) | iPad panel, iPhone swipe and screen | 1–3, and TSK-32/33 merged |
| 5 | [05-verification.md](2026-12-22-chat-names-and-history/05-verification.md) | Real agents, downgrade, simulators, final review | 1–4 |

How sessions run and hand over: [chain.md](2026-12-22-chat-names-and-history/chain.md).
State and facts for the next session: [handoff.md](2026-12-22-chat-names-and-history/handoff.md).

## Global Constraints

- History belongs to a task or a project. Master workspace chats are deleted on close, as today.
- Kept for 30 days after closing. Expiry runs at start-up and every 24 hours.
- Closed chats never appear in `Task.sessions`, `Project.sessions` or their broadcasts.
- Closed transcripts live outside `session-logs`.
- A name the owner typed is never replaced.
- Never guess a terminal chat's conversation: more than one match, or another chat that could have written it, means none.
- Lock order: nothing that waits for a session's queue runs under owner locks. A move holds the queue and waits for the locks.
- Tab labels are cut at 24 characters including the ellipsis. The stored label is never cut.
- Times shown to the user are local, 24-hour.
- Copy, exactly: panel title "Chats"; empty "Chats you close appear here for 30 days."; old machine "Update Taskflow on this machine to see closed chats."; "Can't be restored"; "Desktop only"; menu item "Reopen Closed Chat".
- Additive protocol only: do not bump `PROTOCOL_VERSION` or `MOBILE_PROTOCOL_VERSION`.
- No new npm dependencies.
- Repo rules: `bun` only, no `as any`, no disabled lint rules, no exports nobody uses, no co-author lines in commits, stage files by name.
- Formatting: `bun fmt <your paths>` only; a bare `bun fmt` rewrites the repo.

## Review Focus

1. A terminal chat is closed and restored before its old process has exited: the late exit must not close the restored chat. Pinned in 1.4 and 1.5.
2. ⌘⇧T straight after ⌘W, while the close is still running: it restores that chat, not an older one. Pinned in 3.3.
3. The chat is renamed or closed while its name is being generated: the typed name stays; the generated one lands on the history entry. Pinned in 2.4.
4. The backend dies halfway through a close or a restore: after start-up the chat is in exactly one place, with its transcript. Pinned in 1.3.
5. The same agent runs twice in one folder and only one chat was used: the unused one never takes the other's conversation. Pinned in 2.1.
