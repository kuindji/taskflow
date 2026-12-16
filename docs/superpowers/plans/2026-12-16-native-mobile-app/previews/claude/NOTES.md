# Claude's direction: "Lanes"

## The one idea

Taskflow's world is git worktrees branching off a project, with agents running in them. The overview draws exactly that: each project is a trunk line, and each task is a lane branching off it, the way `git log --graph` draws branches. Sessions sit on the lane as nodes, and the node is the status:

- a solid node pulsing softly: working (`--info`)
- a ring with a notch: waiting for you (`--warning`). The only loud thing on the screen.
- a hollow node: starting (`--muted-foreground`)
- a square node: running in a terminal (CLI, read-only)

The lines carry real structure: subtasks branch off their task's lane, and a task without a worktree runs on the trunk with no branch. Everything around the lanes stays quiet. Anything waiting for the owner also rises into a "Waiting for you" strip at the top of the overview, with Allow / Deny right there, because unblocking is the app's main job.

## Tokens (all from the Taskflow theme)

| Role | Token |
|---|---|
| Screen | `--background` |
| Raised surface (cards, composer, sheets) | `--card` |
| Selected / sheet chrome / user message | `--secondary` (the theme's selection color) |
| Body text | `--foreground` |
| Secondary text, lanes, hairlines | `--muted-foreground`, `--border` |
| Primary action, links | `--accent` |
| Working | `--info` |
| Waiting for you | `--warning` |
| Added lines / done | `--success` |
| Deleted lines / errors / Force stop | `--destructive` |

Derived only with `color-mix()` against `--background` for tints. No hard-coded colors.

## Type

**Atkinson Hyperlegible Next** and **Atkinson Hyperlegible Mono** (Braille Institute, SIL OFL 1.1). One family in two clearly different faces:

- **Next** (sans) for all interface text. It was drawn to be told apart at a glance, which suits an app you check in passing.
- **Mono** only for literal code things: branch names, commands, paths, code blocks. Never for decorative labels.

Scale (pt): 30 large title / 20 title / 17 body / 15 secondary / 13 caption. Left aligned throughout.

## Layout

iPhone overview:

```
studio-mac ●                      [machines]
┌ Waiting for you ────────────────────────┐
│ Claude in TSK-11  Allow `bun test`?     │
│                        [Deny] [Allow]   │
└─────────────────────────────────────────┘
taskflow
│
├─╮ TSK-11 Mobile companion
│ │ task/mobile-companion-app-plan  ↓2 +312 −40
│ ◉ Claude  working
│ ◌ Codex   waiting for you
│
├─╮ Fix FSEvents hang on wake
│ ■ Pi  terminal
│
● Claude (project session)
```

iPad: the overview column (380 pt) on the left, the session on the right.

## What I changed after reviewing the plan

- I first had a tinted near-black backdrop and a single bright accent for status. That's a generic default, and the themes already own the palette, so the status colors now come from the theme's own semantic tokens.
- I dropped a mono font for every small label (counts, times). Mono is now only for code entities, so it means something.
- I started with Recursive, sans and mono modes from one variable font. At phone sizes the two modes looked alike, so code stopped standing out. I switched to Atkinson Hyperlegible Next + Mono.
- Meta strings no longer use middle dots. Git numbers are separate, colored spans.
