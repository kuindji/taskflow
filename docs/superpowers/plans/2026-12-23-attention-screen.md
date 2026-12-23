# Attention Screen Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One list of the SDK chats that wait on the owner: a main tab on iOS, a popup next to the bell on desktop.

**Architecture:** The backend adds "waiting since" times to the status messages it already sends. One shared module decides whether a chat needs attention, why, and in what order. Each app joins that with its own projects and tasks, and draws rows.

**Tech Stack:** Bun, TypeScript, React + Tailwind + Zustand (desktop), React Native + Expo + one Swift module (mobile).

**Spec:** [2026-12-23-attention-screen-design.md](../specs/2026-12-23-attention-screen-design.md). Read it with the section you are on.

**Task:** TaskTray TSK-65. Branch `task/implement-the-attention-screen`.

## Sections

| # | File | Delivers | Depends on |
|---|---|---|---|
| 1 | [01-shared-and-backend.md](2026-12-23-attention-screen/01-shared-and-backend.md) | Shared rules, times on the wire, times across an app update | none |
| 2 | [02-desktop.md](2026-12-23-attention-screen/02-desktop.md) | Store, icon, button and popup | 1 |
| 3 | [03-mobile.md](2026-12-23-attention-screen/03-mobile.md) | Store, rows, tab badge, Attention tab | 1, and the icon from 2.3 |
| 4 | [04-verification.md](2026-12-23-attention-screen/04-verification.md) | Whole suite, by-eye checks, final review | 1–3 |

State and facts for the next session: [handoff.md](2026-12-23-attention-screen/handoff.md).

## Global Constraints

- SDK chats only. CLI sessions never appear, on either surface.
- Order: open requests first, then finished chats. Newest first in each group; chats without a time last in their group. Ties go by session id, so both apps agree.
- Reasons, exactly: "needs approval", "has a question", "plan ready", "needs input", "your turn".
- Copy, exactly: tab, title and tooltip "Attention"; empty "Nothing needs you right now."; "Reconnecting…"; "Connecting…"; "Can't reach this machine."
- Times are short: "now", "12m", "3h", "2d". Never negative.
- Additive protocol only: every new field is optional, and `PROTOCOL_VERSION` and `MOBILE_PROTOCOL_VERSION` don't change.
- The app still starts on Projects. Tab order: Projects, Attention, Limits, Settings.
- No answering from the list, no "mark all as seen", no push, no app icon badge, no TUI change.
- No new npm dependencies. Icons come from the Pen icon pipeline.
- Repo rules: `bun` only, no `as any`, no disabled lint rules, no exports nobody uses, no co-author lines in commits, stage files by name.
- Format with `bun fmt <your paths>`; a bare `bun fmt` rewrites the repo.

## Review Focus

1. A chat has an open request and an unseen finished turn: one row, in the first group, with the request's reason and time. Pinned in 1.1.
2. Two requests are open and the older one is answered: the reason and time move to the other one. Pinned in 1.2.
3. The app updates while a finished chat is unseen: it is still listed with its old time, and a resume file written by the previous version still loads. Pinned in 1.3.
4. A chat is seen or answered elsewhere while this app is offline: after the reconnect its row is gone. Pinned in 2.1 and 3.1.
5. A row tap on iPad keeps the Attention tab, while an alert tap still goes to Projects. Pinned in 3.4.
