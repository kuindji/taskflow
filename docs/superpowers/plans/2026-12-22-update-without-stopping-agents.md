# Update Without Stopping Agents Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Updating or restarting Taskflow waits for SDK chats to finish their turns, relaunches the app, and brings every chat back live without a click.

**Architecture:** A backend coordinator holds new sends and due schedules, lists what is unfinished, and on commit saves a resume list and stops itself in one step. The Electron main process polls it over local HTTP, adds unsaved work reported by the window, and installs or relaunches once the backend has exited. On boot a resumer works through the list with the existing `resumeSession`.

**Tech Stack:** Bun, TypeScript, Claude Agent SDK 0.3.341, Electron, React + Zustand.

**Spec:** [2026-12-22-update-without-stopping-agents-design.md](../specs/2026-12-22-update-without-stopping-agents-design.md). Read it with the section you are on.

**Task:** TaskTray TSK-23. Work in the worktree `.worktrees/zero-downtime-backend-restart`, branch `task/zero-downtime-backend-restart`.

## Sections

| # | File | Delivers | Depends on |
|---|---|---|---|
| 1 | [01-measure.md](2026-12-22-update-without-stopping-agents/01-measure.md) | Resume limit, shutdown time, unused ACP chats: measured | none |
| 2 | [02-chats.md](2026-12-22-update-without-stopping-agents/02-chats.md) | Chats can report activity, hold sending, resume unused, continue after a restart | 1 |
| 3 | [03-coordinator.md](2026-12-22-update-without-stopping-agents/03-coordinator.md) | Wait state, held schedules, routes, resume list, shutdown wiring | 2 |
| 4 | [04-resumer.md](2026-12-22-update-without-stopping-agents/04-resumer.md) | Chats come back after boot | 2, 3 |
| 5 | [05-desktop-main.md](2026-12-22-update-without-stopping-agents/05-desktop-main.md) | Main-process wait controller, menu, IPC | 3 |
| 6 | [06-desktop-ui.md](2026-12-22-update-without-stopping-agents/06-desktop-ui.md) | Waiting dialog, composer hint, unsaved work, saved drafts | 5 |
| 7 | [07-verification.md](2026-12-22-update-without-stopping-agents/07-verification.md) | Full runs with 15 chats, final review | 1–6 |

State and facts for the next session: [handoff.md](2026-12-22-update-without-stopping-agents/handoff.md).

## Global Constraints

- Only SDK chats are waited for and resumed. Terminals, CLI agents and flow steps keep today's behaviour.
- An ordinary Quit never leaves a resume list and never waits.
- Install or relaunch only after the backend process has exited.
- Each listed chat gets one automatic try. Its entry is marked as tried in the file before the try.
- No restart unless the resume list is saved, or the owner chose to go on without it.
- Wait controls: local principal only. Phones and SDK chats get 403.
- No restart within 10 seconds of a key press in the window, unless nothing was unfinished at the start.
- Continue message, exact text: `Taskflow restarted and stopped you partway through. Background commands you had started were stopped too. Check whether your last step finished before repeating it, then continue. If you were waiting for an answer or approval, ask again.`
- The resume list lives in `config.baseDir`, per instance, never in the data folder.
- Additive changes only: don't bump `PROTOCOL_VERSION` or `MOBILE_PROTOCOL_VERSION`.
- Repo rules: `bun` only, no `as any`, no disabled lint rules, no exports nobody uses, no co-author lines in commits, stage files by name. Format with `bun fmt <your paths>`.
- Test against a sandboxed backend (`TASKFLOW_CONFIG_DIR`, `TASKFLOW_PORT_FILE`), never the owner's real data. Never bring an app to the front.

## Review Focus

1. Stop pressed during the wait on a chat with queued messages: nothing is sent after the restart. Pinned in 2.2 and 4.1.
2. Taskflow crashes halfway through resuming: the chats already tried are not tried again, and none gets a second continue message. Pinned in 4.1.
3. A new chat started from the desktop during the wait (its first prompt has no `clientMessageId`): the prompt is queued, not rejected as busy. Pinned in 2.2.
4. The backend hangs during the wait: Update now still works. Pinned in 5.1.
5. The install fails after the backend has stopped: the app reopens in the old version with every chat. Pinned in 5.1 and 5.2.
