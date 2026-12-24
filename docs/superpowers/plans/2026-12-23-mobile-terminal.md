# Mobile Terminal Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Open, use, start, resume and close terminal (CLI) sessions from the iPhone and iPad app.

**Architecture:** The backend tracks which clients show each PTY and sizes it to the smallest of them. Phones get the existing snapshot, output and input messages, limited to terminals they are attached to. Once a phone has used a terminal, the backend itself answers what apps ask it. The app draws them in a native view ported from t3code (`libghostty-vt`), driven by the desktop's own attachment logic, moved into `@taskflow/shared`.

**Tech Stack:** Bun, TypeScript, `@xterm/headless`, React + xterm.js (desktop), OpenTUI, React Native 0.88 + Expo 58, Swift, `libghostty-vt` 1.0.2.

**Spec:** [2026-12-23-mobile-terminal-design.md](../specs/2026-12-23-mobile-terminal-design.md). Read it with the section you are on.

**Task:** TaskTray TSK-40.

## Sections

| # | File | Delivers | Depends on |
|---|---|---|---|
| 1 | [01-native-module.md](2026-12-23-mobile-terminal/01-native-module.md) | The Ghostty view builds and draws our snapshots in the app. **Gate** | none |
| 2 | [02-shared-size.md](2026-12-23-mobile-terminal/02-shared-size.md) | One size per terminal, who answers queries, desktop and TUI | none |
| 3 | [03-phone-access.md](2026-12-23-mobile-terminal/03-phone-access.md) | Phone access in the backend, saved output at phone width | 2 |
| 4 | [04-terminal-screen.md](2026-12-23-mobile-terminal/04-terminal-screen.md) | The live terminal screen, key bar, paste, menu | 1–3 |
| 5 | [05-sessions.md](2026-12-23-mobile-terminal/05-sessions.md) | Interrupted and ended sessions, New session, Chats | 4 |
| 6 | [06-verification.md](2026-12-23-mobile-terminal/06-verification.md) | Real agents, devices, locked Mac, final review | 1–5 |

How sessions run and hand over: [chain.md](2026-12-23-mobile-terminal/chain.md).
State and facts for the next session: [handoff.md](2026-12-23-mobile-terminal/handoff.md).

## Global Constraints

- The grid is the smallest `cols` and smallest `rows` over all clients that report a size. With none, the last grid stays.
- A client never reports the shared grid as its own size.
- A size change keeps its place in the output: what came before it is parsed at the old size, by everyone.
- A phone silent for 35 seconds counts as gone until its next message.
- Once a phone has been attached to a process, the backend's own terminal answers its queries until it ends, and clients' answers are dropped. The phone never answers. A session no phone has touched works as today.
- A phone receives `TERMINAL_OUTPUT` and `TERMINAL_GRID` only for terminals it is attached to.
- Input frames from one client reach the PTY in the order they were sent. No disk read may sit in front of a live PTY's input.
- Phones still can't send `cwd`, `shell`, `editorId`, `filePath` or `line` on create. Add no other limits on what a phone may do.
- The phone asks for 2,000 lines of scrollback.
- Terminal text: JetBrains Mono, 12 pt by default, saved per device.
- Copy, exactly: "Sized for another device"; "Reconnecting…"; "Update Taskflow on this machine to open terminals here."; "This stops the shell and anything running in it."
- Additive protocol only: do not bump `PROTOCOL_VERSION` or `MOBILE_PROTOCOL_VERSION`. A backend without `TERMINAL_ATTACH` gets today's behaviour from desktop and TUI. An older desktop beside a phone may draw wrong until the phone leaves; it must get its size back and never cause a second answer.
- iOS 18.0 minimum. No new npm dependencies. The Ghostty framework is downloaded, never committed.
- Ported files carry the header used in `packages/mobile/modules/taskflow-background-grace/ios/TaskflowBackgroundGraceSubscriber.swift`, with commit `9b5a8d8c6ef00f06512358235f32dc091738a057`.
- Master workspace sessions stay out of reach of phones (TSK-58). Lifted when `main` was merged on 2026-12-24.
- Repo rules: `bun` only, no `as any`, no disabled lint rules, no exports nobody uses, no co-author lines in commits, stage files by name, `bun fmt <your paths>` only.

## Review Focus

1. The phone locks or loses signal while it holds the terminal at 54 columns: the desktop gets its width back without anyone touching it. Pinned in 2.2, 4.2.
2. The Mac is locked and an app asks for the cursor position: it gets one answer, and unlocking doesn't type old ones into the app. Pinned in 2.3, 6.4.
3. Fast typing on the phone, also right after a paste: characters arrive in order. Pinned in 3.1, 4.2.
4. A multi-line prompt is pasted into Claude: it arrives as one paste and is not submitted line by line. Pinned in 4.1, 4.2.
5. A session is interrupted after being shown at two widths: its saved output is readable on the phone. Pinned in 3.3.
