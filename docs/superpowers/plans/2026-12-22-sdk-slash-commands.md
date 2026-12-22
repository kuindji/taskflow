# SDK Slash Commands Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Typing `/` in an SDK chat, on desktop or mobile, opens a searchable menu of everything the agent can run there, and Codex gains `/compact`, `/review` and skills.

**Architecture:** Each SDK driver keeps its agent's current command list in memory and returns it through `listCommands()` on its handle. Clients pull it with one new session request when the menu opens; it is never streamed, put in the snapshot or persisted. Filtering, ordering and open/close rules are one pure module in `session-ui`, drawn separately by the desktop and mobile composers.

**Tech Stack:** Bun, TypeScript, Claude Agent SDK 0.3.341, Codex app-server 0.179.0, ACP, React + Tailwind + Zustand (desktop), React Native 0.88 (mobile).

**Spec:** [2026-12-22-sdk-slash-commands-design.md](../specs/2026-12-22-sdk-slash-commands-design.md). Read it with the section you are on.

**Task:** TaskTray TSK-34. Branch `task/agent-slash-actions-2`.

## Sections

| # | File | Delivers | Depends on |
|---|---|---|---|
| 1 | [01-backend-list.md](2026-12-22-sdk-slash-commands/01-backend-list.md) | Shared type, request, Claude and ACP lists | none |
| 2 | [02-codex.md](2026-12-22-sdk-slash-commands/02-codex.md) | Codex list, `/compact`, `/review`, skills | 1 |
| 3 | [03-desktop-menu.md](2026-12-22-sdk-slash-commands/03-desktop-menu.md) | Menu rules, store, desktop menu | 1 |
| 4 | [04-mobile-menu.md](2026-12-22-sdk-slash-commands/04-mobile-menu.md) | Mobile menu | 3 |
| 5 | [05-verification.md](2026-12-22-sdk-slash-commands/05-verification.md) | Live agents, desktop and simulator pass, final review | 1–4 |

How sessions run and hand over: [chain.md](2026-12-22-sdk-slash-commands/chain.md). State and facts: [handoff.md](2026-12-22-sdk-slash-commands/handoff.md).

## Global Constraints

- The list is never a stream event, never in the snapshot, never written to `.sdk.jsonl`.
- Descriptions are one line, at most 200 characters, trimmed on the backend.
- Picking a row never sends. Escape on an open menu never interrupts a turn.
- The menu never offers a command that `validatePrompt` would refuse by name.
- OpenCode stays limited to `/compact`.
- A Codex review never runs with wider access than the chat shows.
- Exact copy: "Codex has no /name command in SDK chat.", "Couldn't load Codex skills", "Conversation compacted", "Loading commands…", headings "Commands" and "Skills".
- Additive protocol change only: do not bump `PROTOCOL_VERSION` or `MOBILE_PROTOCOL_VERSION`.
- Repo rules: `bun` only, no `as any`, no disabled lint rules, no exports nobody uses, no co-author lines in commits, stage files by name.
- `bun fmt <your paths>` only. `oxlint` ignores worktrees; the working command is in `handoff.md`.

## Review Focus

1. A Codex review is stopped by the user: the stop must reach Codex, and the chat must leave "working". Pinned in 2.3.
2. The phone talks to an older backend without the request: no menu, no error, typing works. Pinned in 3.2.
3. `/compact` typed in full and Enter pressed once sends it, menu open or not. Pinned in 3.3.
4. A pasted path (`/Users/me/x`) neither opens the menu nor gets refused by Codex. Pinned in 2.2 and 3.1.
5. Permissions tightened in the chat, then `/review`: the review gets the new ones, or does not start. Pinned in 2.3.
