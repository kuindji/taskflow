# Provider Limits and Main Tabs Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show each agent account's weekly limit in Taskflow (desktop dialog, mobile tab), and give the iOS app three main tabs: Projects, Limits, Settings.

**Architecture:** The backend reads limits on request from each agent's own CLI or SDK, throttles and keeps the last readings in memory, and answers one WebSocket request. Pacing and formatting live in `@taskflow/shared`; desktop and mobile each draw the card. On mobile one native `UITabBar` view (ported from t3code) sits at the bottom of the sidebar column on iPad and of the screen on iPhone, inside the existing Home route.

**Tech Stack:** Bun, TypeScript, Claude Agent SDK 0.3.341, React + Tailwind + Zustand (desktop), React Native 0.88 + Expo 58 + Swift (mobile).

**Spec:** [2026-12-22-provider-limits-and-main-tabs-design.md](../specs/2026-12-22-provider-limits-and-main-tabs-design.md). Read it with the section you are on.

**Tasks:** TaskTray TSK-32 and TSK-33.

## Sections

| # | File | Delivers | Depends on |
|---|---|---|---|
| 1 | [01-backend-limits.md](2026-12-22-provider-limits-and-main-tabs/01-backend-limits.md) | Shared types and pacing rules, three readers, the service, the request | none |
| 2 | [02-desktop-dialog.md](2026-12-22-provider-limits-and-main-tabs/02-desktop-dialog.md) | Sidebar icon, dialog and card on the desktop | 1 |
| 3 | [03-mobile-tabs.md](2026-12-22-provider-limits-and-main-tabs/03-mobile-tabs.md) | Native bar, tab shell, Projects and Settings tabs | none |
| 4 | [04-mobile-limits.md](2026-12-22-provider-limits-and-main-tabs/04-mobile-limits.md) | Limits tab, "Show notifications" | 1, 3 |
| 5 | [05-verification.md](2026-12-22-provider-limits-and-main-tabs/05-verification.md) | Licenses, live comparison, simulator checks, final review | 1–4 |

How sessions run and hand over: [chain.md](2026-12-22-provider-limits-and-main-tabs/chain.md).

State and facts for the next session: [handoff.md](2026-12-22-provider-limits-and-main-tabs/handoff.md).

## Global Constraints

- Weekly limits only. Desktop shows the primary machine only.
- Nothing is read until a client asks. At most one read per account per 2 minutes, failed attempts included, the refresh button included.
- After a failed Claude read the wait is 10, then 30, then 60 minutes until one succeeds. "Not signed in" is not a failure: it waits 2 minutes.
- 25-second timeout per account. Child processes are always stopped.
- Responses carry no email, token or folder path.
- Bands: below 70 normal (accent), below 90 warning, otherwise critical (danger).
- Times are the viewer's local time, 24-hour.
- Additive protocol change only: do not bump `PROTOCOL_VERSION` or `MOBILE_PROTOCOL_VERSION`.
- iOS deployment target stays 18.0. No new npm dependencies, no patched dependencies.
- Repo rules: `bun` only, no `as any`, no disabled lint rules, no exports nobody uses, no co-author lines in commits, stage files by name, work on `main`.
- Files ported from t3code start with `// Adapted from t3code (MIT, https://github.com/pingdotgg/t3code, fadb1847): <path>`.
- Formatting: `bun fmt <your paths>` only; a bare `bun fmt` rewrites the repo.

## Review Focus

1. Two clients (or a double click) ask at once: one read per account, both get it. Pinned in 1.4.
2. One agent hangs: the other rows still arrive before the client's 30-second timeout. Pinned in 1.4.
3. An account's folder changes or the account is deleted between reads: its old reading never appears under another account. Pinned in 1.4.
4. The machine is switched or drops while a request runs: the old machine's rows never show for the new one. Pinned in 2.1 and 4.1.
5. A reading with no reset time or a passed reset draws without ghost or marks; a percentage outside 0–100 fills to the nearest end and keeps its marks. Pinned in 1.1.
