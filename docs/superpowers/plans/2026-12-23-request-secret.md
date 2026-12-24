# Agents Can Ask for a Key Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An agent in an SDK chat can ask for a key with `request_secret`; the owner answers on desktop or phone, now or hours later, and the value never enters the chat.

**Architecture:** Each request is a transcript item (`secret_request`), so saving, replay, history and sync to every device come from what the transcript already does. The item also says how far the answer got, so a crash can't separate the two. A small service holds the open tool calls and writes answers to private files; when the call has ended, the chat sends the answer itself, ahead of its queue. Requests are kept apart from `pendingRequests`, because those block sending.

**Tech Stack:** Bun, TypeScript, React + Zustand, React Native (Expo), MCP over HTTP with SSE.

**Spec:** [2026-12-23-request-secret-design.md](../specs/2026-12-23-request-secret-design.md). Read it with the section you are on.

**Task:** TaskTray TSK-67. Work in the worktree `.worktrees/tsk-67-work-item`, branch `task/tsk-67-work-item`.

## Sections

| # | File | Delivers | Depends on |
|---|---|---|---|
| 1 | [01-shared-and-files.md](2026-12-23-request-secret/01-shared-and-files.md) | Types, validation, message format, private files, no way to them through file views | none |
| 2 | [02-chats.md](2026-12-23-request-secret/02-chats.md) | Chats hold open requests, show them as needing the owner, deliver late answers | 1 |
| 3 | [03-tool.md](2026-12-23-request-secret/03-tool.md) | The tool, its 5-minute wait, answers from clients, every agent connection | 1, 2 |
| 4 | [04-desktop.md](2026-12-23-request-secret/04-desktop.md) | Card, rows and store on desktop | 1–3 |
| 5 | [05-phone.md](2026-12-23-request-secret/05-phone.md) | Card and rows on iPhone and iPad | 1–4 |
| 6 | [06-verification.md](2026-12-23-request-secret/06-verification.md) | Runs with real agents, leak check, final review | 1–5 |

State and facts for the next session: [handoff.md](2026-12-23-request-secret/handoff.md).

## Global Constraints

- The value never goes into: a transcript, a `SdkStreamEvent`, a log, an error message, a notification, a tool result, or the data folder.
- Files: `<config.baseDir>/secrets/<32 hex>`, folder `0700`, file `0600`, deleted 24 hours after saving, checked at start and every hour.
- Wait: 300 000 ms; Antigravity 165 000 ms. Keep-alive every 15 000 ms.
- At most 5 unsettled requests per chat (pending, or answered and not yet with the agent), 1 to 8 fields per request, 4096 characters per value, single-line, 16 KB of details per request. Only one trailing line break (`\n` or `\r\n`) is removed from a value; other whitespace stays.
- An open request never blocks sending, steering or the queue.
- To clients an open request counts as kind `"question"`: apps in use don't know a new kind.
- Additive changes only: don't bump `PROTOCOL_VERSION` or `MOBILE_PROTOCOL_VERSION`.
- SDK chats only. No TUI, no `taskflow-cli` command, no composer key detection.
- Ported code keeps the header `// Ported from t3code (MIT): <path> at 38ca159 (<what>).`
- Repo rules: `bun` only, no `as any`, no disabled lint rules, no exports nobody uses, no co-author lines in commits, stage files by name, never commit `bun.lock`. Format with `bun fmt <your paths>`.
- Test against a sandboxed backend (`TASKFLOW_CONFIG_DIR`, `TASKFLOW_PORT_FILE`), never the owner's data. Use made-up values, never a real key. Never bring an app to the front.

## Review Focus

1. The owner answers in the same moment the 5 minutes run out or the agent drops the call: the agent gets the answer exactly once. Pinned in 3.1 and 3.2.
2. The answer is saved, but Taskflow crashes or the agent dies before it arrives: it is sent once after Resume, or the card is back and says so. Pinned in 2.3 and 3.1.
3. The queue is on hold after Stop when the owner answers a waiting card: the answer still starts a turn, and the held messages stay held. Pinned in 2.3.
4. An open card in a very long chat, outside the loaded history or trimmed from the log: it still shows and can be answered. Pinned in 2.1 and 2.2.
5. The owner is halfway through typing a key when other chat updates arrive or another card opens: what was typed stays, in the right card. Pinned in 4.2 and 5.1.
