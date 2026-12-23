# CLI or SDK for actions, flows and schedules, and actions on the phone: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Each action, inline flow step and schedule runs as CLI or SDK as chosen, and the phone can start saved actions.

**Architecture:** A `sessionMode` field on the saved item, turned into launch fields by one shared helper. `resolveEffectiveMode` stops forcing CLI for flows and internal runs. A scheduled SDK run has a session record flagged `internal`, which the visibility filter drops and closing removes. The phone launches actions with the existing `SESSION_CREATE`.

**Tech Stack:** Bun, TypeScript, React (Electron UI), React Native (Expo), OpenTUI.

**Spec:** `docs/superpowers/specs/2026-12-23-action-session-mode-design.md`

## Sections

1. [Saved mode: types, storage, API, taskflow-cli](2026-12-23-action-session-mode/1-saved-mode.md)
2. [SDK flow steps](2026-12-23-action-session-mode/2-flows.md)
3. [Hidden SDK schedule runs](2026-12-23-action-session-mode/3-schedules.md)
4. [Desktop and TUI](2026-12-23-action-session-mode/4-desktop-tui.md)
5. [Phone](2026-12-23-action-session-mode/5-phone.md)

State and gotchas: [handoff](2026-12-23-action-session-mode/handoff.md). 2 needs 1; 3 needs 1 and 2; 4 needs 1; 5 needs 1.

## Global Constraints

- `sessionMode?: SessionMode | "default"`. Absent means CLI.
- New items made in an editor (desktop, TUI), or with `schedule create` / `action create`, are saved with `"default"`. The client sends it; the API stores a missing field as missing.
- A saved mode the agent or its options can't do (Pi; Antigravity with Remote Control) runs as CLI, never as an error. An ordinary chat launch with `mode: "sdk"` still fails as today.
- Saving an item without the field keeps the stored mode: older clients save whole records.
- A scheduled SDK run shows no tab, tray status, alert or phone entry while it runs; afterwards it is in the project's closed chats. What a CLI run does today stays the same: `taskflow-cli notify` works, the schedule names its running session, an archived project comes back.
- The built-in Commit action and agent commands stay CLI.
- `bun`, never npm or yarn. No `as any`. No new export that nothing imports. No co-author line in commits.
- Both `taskflow-cli.sh` and `taskflow-cli-bin.ts` change together.

## Review Focus

- A step's chat calls `action complete` from inside itself: the next step starts and the old chat closes once (section 2).
- Taskflow stops during a hidden run: the next start puts it into history and shows no tab (section 3).
- A hidden run asks for approval: no badge or alert anywhere, and the timeout closes it (section 3).
- An action saved as SDK is started with Pi from the run menu: it runs as CLI (sections 1 and 4).
- The phone talks to an older backend that refuses the action list: New session works as before (section 5).
