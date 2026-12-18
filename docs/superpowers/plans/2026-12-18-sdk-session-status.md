# SDK Session Status (TSK-22) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (or subagent-driven-development) to implement this plan section by section. Steps use checkbox (`- [ ]`) syntax for tracking. Each section runs in its own session: read `handoff.md` first, then only your section file.

**Goal:** SDK sessions get a separate, persistent **input** status (an approval, question or plan waiting for an answer), and their **attention** status (turn finished or error) clears when someone views the session, on desktop or phone. CLI sessions keep today's behaviour.

**Architecture:** This follows t3code's thread pills.

- **Status on the wire.** The backend keeps today's wire statuses (a pending request is still `attention`). It adds `null` ("no status") and, for each SDK session, the opaque id of its **unseen outcome**: a finished turn or an error that nobody has viewed. Idle SDK sessions whose outcome was seen report no status.
- **Input is derived on the client.** Clients show an SDK session with pending requests as **input**, using the pending counts they already receive. Everything else keeps its status.
- **Marking an outcome seen.** A new request, `SDK_SESSION_VISIT { sessionId, outcome }`, marks that outcome seen. The backend broadcasts the result and also sends the requester a fresh snapshot.
- **Who sends visits.** On desktop, the SDK pane that is actually mounted sends them while the window is focused and Settings is closed. On mobile, a foregrounded, unobscured session screen sends them.

**Tech Stack:** Bun, TypeScript, Zustand (desktop UI, mobile-core), React (Electron renderer), React Native/Expo (mobile), bun test.

**Spec:** Owner decision on TaskTray TSK-22, 2026-12-18: "Keep cli versions as is. For sdk, I would separate 'user input' and keep everything else as attention (internally, you can have t3code statuses). 'User input' persists until input. Attention resets on focus." The investigation behind this plan (t3code's `resolveThreadStatusPill` and its visit watermark, and Taskflow's current paths) is summarised in `2026-12-18-sdk-session-status/handoff.md`.

## Sections

| # | File | Scope | Depends on |
|---|------|-------|------------|
| 1 | [01-backend.md](2026-12-18-sdk-session-status/01-backend.md) | Shared types, derived SDK status, unseen flag, `SDK_SESSION_VISIT`, tray, mobile policy | none |
| 2 | [02-desktop.md](2026-12-18-sdk-session-status/02-desktop.md) | Desktop store (null status, `input`), visit sender, dots, aggregation, tray | 1 |
| 3 | [03-mobile.md](2026-12-18-sdk-session-status/03-mobile.md) | mobile-core store, visit hook, labels, dots, alerts, simulator check | 1 |
| 4 | [04-verify.md](2026-12-18-sdk-session-status/04-verify.md) | Desktop hand check against a dev backend, final Sol review | 2, 3 |

Sections 2 and 3 are independent once Section 1 lands.

State file: [handoff.md](2026-12-18-sdk-session-status/handoff.md).

## Global Constraints

- **CLI is unchanged.** CLI (PTY) sessions behave exactly as today: after 3 s of idle output they go to `attention`, which clears locally on focus. No CLI code path shows `input` or sends `SDK_SESSION_VISIT`. The `POST /api/sessions/:id/status` hook allowlist stays as it is.
- **Wire vocabulary.** `SessionStatus` stays `"working" | "attention" | "initializing"` on the wire. The only wire changes are additive:
  - `status: null`;
  - `outcome` on SDK `SESSION_STATUS`;
  - `outcomes` on the pending list;
  - the new `SDK_SESSION_VISIT` request.
- **Input is display-only.** `input` exists only as `DisplaySessionStatus`, which `displaySessionStatus()` derives (SDK and pending > 0). The precedence everywhere is `input` > `attention` > `working` > `initializing`. The tray shows input as attention.
- **Viewing never clears input.** Only answering the request (`request.resolved`) does.
- **Memory only.** The unseen outcome id lives in memory only, as `crypto.randomUUID()`. A resumed session starts with nothing unseen. Nothing new goes to disk.
- **The backend owns clears.** Clients never clear an SDK status locally. Only backend events do.
- **Mixed versions.**
  - Old clients against the new backend keep their current behaviour, plus correct clears (`null`).
  - New clients against an old backend see no `outcome`, send no visits, and still show input from the pending counts.
  - `MOBILE_PROTOCOL_VERSION` isn't bumped.
- **Colours.**
  - `input` uses the theme's `info` token (desktop `bg-info`, mobile `theme.info`) and doesn't pulse.
  - `attention` keeps `warning` with its pulse.
  - `working` keeps `success`.
- **TUI.** The TUI doesn't change.
- **Shared worktree.** Stage files by explicit path, scope `bun fmt` to your files, never push, and add no commit trailers. Log each commit on TaskTray TSK-22.

## Review Focus

1. **A turn finishes while the user is looking at it.** No lasting attention: the mounted pane or the focused screen visits the new outcome straight away (Section 2 Task 2, Section 3 Task 2/3).
2. **A turn completes while a request is pending.** The outcome change is published even though the wire status stays `attention`. A visible client acknowledges it, so answering later doesn't leave a stale attention (Section 1 Tasks 2/3 "Completion under input").
3. **Late or misdirected visits.** Outcome ids are unique across generations. A stale visit changes nothing and returns a fresh snapshot to its sender (Section 1 Task 3).
4. **Unfocused window, Settings open, background app, a sheet over the chat, or a reload in an unfocused window.** No visit until the session is really visible (Section 2 Task 2, Section 3 Task 2/3).
5. **Lifecycle and visibility.** Closing (explicit close or owner drain) clears input. A move out of master sends mobile the current status and the pending count, even when it's 0. A reconnect retries visits for an unchanged outcome (Sections 1-3).
