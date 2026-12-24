# Unsent Answers Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Unsent chat text follows the owner between desktop and phone, and a chat with an unsent answer is listed in Attention.

**Architecture:** The backend keeps one draft per chat in its own file, decides when it is listed, and tells every app. One sync engine in `packages/session-ui` saves edits, merges and settles sends for both apps; each app only wires it to its connection, its storage and "the owner left the chat". The Attention lists read one new store slice.

**Tech Stack:** Bun, TypeScript, Zustand, React (desktop), React Native + Expo (phone).

**Spec:** [2026-12-24-draft-reminders-design.md](../specs/2026-12-24-draft-reminders-design.md). Read it with the section you are on.

## Sections

| # | File | Delivers | Depends on |
|---|---|---|---|
| 1 | [01-shared-and-backend.md](2026-12-24-draft-reminders/01-shared-and-backend.md) | Types, attention rule, draft service, messages, sends, clean-up | none |
| 2 | [02-sync-engine.md](2026-12-24-draft-reminders/02-sync-engine.md) | Merge rules and the sync engine in `session-ui` | 1 |
| 3 | [03-desktop.md](2026-12-24-draft-reminders/03-desktop.md) | Storage, wiring, leaving, rows, interrupted chats | 2 |
| 4 | [04-mobile.md](2026-12-24-draft-reminders/04-mobile.md) | The same on iPhone and iPad | 2 |
| 5 | [05-verification.md](2026-12-24-draft-reminders/05-verification.md) | Both apps together, whole suite, final review | 1–4 |

State and facts for the next session: [handoff.md](2026-12-24-draft-reminders/handoff.md).

## Global Constraints

- SDK chats only. No CLI sessions, no TUI change, no push notification.
- Reason text, exactly: "unsent answer". Order: open requests, finished chats, unsent answers; newest first in each; ties by session id.
- Listed at once on leaving, or 60 seconds after the last edit. The backend decides.
- A text over 100,000 characters (`CHAT_DRAFT_MAX_LENGTH`) is neither synced nor listed.
- Additive protocol only: `PROTOCOL_VERSION` and `MOBILE_PROTOCOL_VERSION` don't change. Against an older backend both apps work as today, with no error on screen.
- Only an edit or a send empties a draft. Eviction from memory never does.
- Broadcasts and messages from agents or actions never empty a draft.
- Images, queued edits, question cards and key cards are not synced. Never write key card text anywhere.
- Repo rules: `bun` only, no `as any`, no disabled lint rules, no exports nobody uses, no co-author or other trailers in commits. Format with `bun fmt <your paths>`.
- Another agent works in this checkout: stage files by name, never `git add -A`, never a bare `git stash`.

## Review Focus

1. The phone's save arrives but its answer is lost, and the text is then sent from the Mac: the phone shows an empty input and no row. Pinned in 2.1 and 2.2.
2. Both devices show the chat and the other one adds text just before Send: the added text stays. Pinned in 1.3.
3. Send is pressed within the typing pause, and the app is killed: no half-typed row stays. Pinned in 1.3 and 2.2.
4. A machine is detached, or the phone switches machines, with drafts in memory: nothing is emptied on the backend. Pinned in 2.2.
5. The owner deletes the last word while the save of the longer text comes back: the word stays deleted. Pinned in 2.2.
