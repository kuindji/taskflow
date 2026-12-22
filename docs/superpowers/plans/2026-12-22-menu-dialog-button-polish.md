# Menu, dialog and button polish: implementation plan (TSK-54)

> **For agentic workers:** this plan runs as chained Taskflow sessions, one section each. Follow [chain.md](2026-12-22-menu-dialog-button-polish/chain.md). REQUIRED SUB-SKILL: superpowers:executing-plans.

**Goal:** Give every desktop menu, dialog, popover, select, tooltip, button and field the approved "Quiet" look and motion.

**Architecture:** One style module, `packages/ui/src/components/ui/overlay-styles.ts`, holds the class strings the overlay primitives share. Buttons and fields are restyled in their own files. Call-site overrides that fight the new look are removed. Closing fades come from a short-lived inert copy of the closed element, so Radix behaviour stays as it is.

**Tech stack:** React 19, Tailwind CSS 4, tw-animate-css, radix-ui, bun test with happy-dom.

**Spec:** [2026-12-22-menu-dialog-button-polish-design.md](../specs/2026-12-22-menu-dialog-button-polish-design.md)

## Sections

| # | File | Delivers |
|---|---|---|
| 1 | [01-menus.md](2026-12-22-menu-dialog-button-polish/01-menus.md) | Shared styles, closing animation, menus, select list, popover, tooltip, two chat menus |
| 2 | [02-buttons-and-fields.md](2026-12-22-menu-dialog-button-polish/02-buttons-and-fields.md) | Buttons, inputs, select triggers, textareas, labels, and their call sites |
| 3 | [03-dialogs.md](2026-12-22-menu-dialog-button-polish/03-dialogs.md) | Dialog and alert dialog, footers, dialog call sites |
| 4 | [04-verification.md](2026-12-22-menu-dialog-button-polish/04-verification.md) | Every menu and dialog checked in the running app, fixes, cleanup |

State lives in [handoff.md](2026-12-22-menu-dialog-button-polish/handoff.md).

## Global constraints

- Exact sizes, colours and timings come from the spec's Look and Motion tables.
- Tailwind spellings used throughout: hairline `border-foreground/11`, highlight `bg-foreground/8`, stronger hover `bg-foreground/13`, 12px `text-xs`, muted text `text-ansi-comment`, delete text `text-destructive-text`, main button text `text-accent-button-foreground`.
- Destructive tints are `bg-destructive/10` and `/14`, never higher: `--destructive-text` is corrected for up to 14%.
- No new dependencies. No `as any`. No export without a user. No disabled lint rules.
- Mobile, TUI, theme JSON and `packages/shared` are not touched. Importing existing shared helpers is fine.
- The layout inside Settings, Appearance, Schedules and Flows stays. So do hand-made `<button>` rows and tabs, and the chat composer and cards.
- Animations are CSS classes. The only script is the one that places and removes the fading copy. No `data-[state=closed]` animation classes anywhere: they would keep Radix content mounted.
- `FlowManagementDialog.backup.tsx` is an unused copy. Only touch it if the type check fails because of it.

## Review focus

1. Right-clicking the same row again while its old menu fades: the new menu opens at the new point and arrow keys work in it. (Section 1, Task 1)
2. Choosing a menu item that opens a terminal or a dialog: focus lands and stays there. (Section 1, Task 1)
3. A re-render while a menu or dialog is open: no copy appears over it. (Section 1, Task 1)
4. A menu closing over a browser tab: the browser doesn't cover it mid-fade. (Section 1, Task 1; Section 4)
5. Dialogs with long text or a small window: nothing is clipped, and buttons stay reachable. (Section 4)
