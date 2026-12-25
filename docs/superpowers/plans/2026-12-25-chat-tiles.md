# Chat Background Tiles Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A very faint hand-drawn tile behind SDK chats on desktop, web, iPhone and iPad (TSK-89).

**Architecture:** BearingKind owns the drawing; a script copies it into Taskflow. One shared function turns a theme's accent and chat background into an opacity. Desktop paints a masked CSS layer; the phone paints a small native view ported from BearingKind.

**Tech Stack:** Bun, TypeScript, React 19, Tailwind v4, Vite, Expo 58 modules (Swift).

**Spec:** `docs/superpowers/specs/2026-12-25-chat-tiles-design.md`. The approved look is `previews/index.html` and `previews/mobile.html` in this plan's folder.

## Sections

In this order. State is in `2026-12-25-chat-tiles/handoff.md`.

1. [The drawing](2026-12-25-chat-tiles/1-drawing.md) (BearingKind, then the copy in Taskflow)
2. [Strength and desktop](2026-12-25-chat-tiles/2-desktop.md)
3. [iPhone and iPad](2026-12-25-chat-tiles/3-phone.md)

## Global Constraints

- Contrast target 1.065:1 between the tile's ink and the chat background; opacity at most 0.08; 0 when a colour can't be read.
- Ink is the theme's `accent`. One repeat is 384 px (pt on the phone).
- Chats and saved transcripts only: no terminals, sidebars, settings or other panes. No on/off setting.
- The tile never takes clicks or touches and is hidden from screen readers.
- Taskflow's build never reads BearingKind.
- Use `bun`. No `as any`. No disabled lint rules. Export only what another file uses. No co-author line in commits.
- Format with `bun fmt <paths>`, never bare. Run UI and mobile component tests one file at a time.
- In BearingKind, work in `main/` and commit only this plan's files: another agent has uncommitted work there.

## Review Focus

1. The packaged app loads its UI from `file://`, where a mask image in its own file is blocked by CORS and the tile silently disappears. It must be inlined in the CSS (section 2).
2. A theme whose accent is a CSS colour we can't read (`color-mix(...)`) doesn't throw: desktop shows no tile (section 2); the phone already falls back to the accent the theme had without overrides, and tints the tile with that (section 3).
3. Selecting text, clicking and scrolling in the chat work as before with the layer present (section 2).
4. Changing the theme while a chat is open recolours the tile at once, without leaving the old one (section 3).
5. A phone build without the native view shows the plain background, not an error box (section 3).
