# Chat Design Tweaks Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fold the agent's notes into its step groups, take the brown out of Baby Sleep, calm the input box, and bring open requests out from behind it.

**Architecture:** The Claude driver saves the provider's stop reason in the `phase` field Codex already fills, and a pure function in `segments.ts` decides what folds. Three theme variables replace accent tints. One `SdkRequestPanel` owns headers, collapsing and motion; the three request cards become plain forms inside it.

**Tech Stack:** Bun, TypeScript, React 19, Zustand, Tailwind v4, `@anthropic-ai/claude-agent-sdk` 0.3.355.

**Spec:** `docs/superpowers/specs/2026-12-24-chat-design-tweaks-design.md`, with the approved look in `2026-12-24-chat-design-tweaks-preview.html` beside it. Read both.

## Sections

One commit each, on `main`, in this order. Start with `handoff.md`.

1. [Notes and replies](2026-12-24-chat-design-tweaks/1-notes-and-replies.md)
2. [Colour and input box](2026-12-24-chat-design-tweaks/2-colour-and-input.md)
3. [Request panel and motion](2026-12-24-chat-design-tweaks/3-request-panel.md)

## Global Constraints

- Use `bun`. No `as any`. No disabled lint rules. Export only what another file uses. No co-author line in commits.
- Desktop only. `packages/mobile` keeps its behaviour and its tests pass unchanged.
- Themes other than Baby Sleep keep today's tints exactly.
- The input box keeps both layers, its sizes, radii, text and buttons.
- Open: 420ms `cubic-bezier(0.22, 1, 0.36, 1)`. Close: 300ms `cubic-bezier(0.32, 0.72, 0, 1)`. Neither with reduced motion.
- Run tests from the repo root, UI component tests one file at a time. Format with `bun fmt <paths>`, never bare `bun fmt`.
- Before each commit: the section's tests, `bun run typecheck`, `bunx oxlint` on the changed files. These don't depend on each other, so run them at the same time.

## Review Focus

1. A reply followed by background work in the same turn stays visible (section 1).
2. An interrupted message has no mark: it stays visible until work follows it (section 1).
3. A step group the owner opened stays open when a new note and step join it (section 1).
4. A second request arriving while the owner types an answer leaves the open form and its text alone (section 3).
5. A request arriving while the others are collapsed by the owner shows as one more line and opens nothing (section 3).
