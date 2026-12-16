# Claude's direction, v2: the desktop sidebar on a phone

v1 ("Lanes", git history at `71abe614`) drew the overview as a git graph. The owner preferred it to Neon's set but asked to stay closer to desktop Taskflow (2026-12-16):

- They run 10–15 tasks at once, rarely more than one agent per task. **Tasks are the unit**, and the **agent pills** are how they scan for what needs attention.
- On the desktop, the workspace header switches between a task's agent, CLI, and browser tabs.
- On the phone: tasks start collapsed, showing only their pills. Tapping one expands it in place; **one task is expanded at a time**.
- On the iPad: a sidebar plus the workspace header toolbar.
- **No subtasks** in the sidebar: subagents and subtasks are the agent's responsibility, not the owner's.
- **A project is a workspace** too: its row carries the main checkout's git badge and the project-level agents' pills, and opens like a task (expands on the iPhone, fills the workspace on the iPad). The chevron only folds the project's task list.

## What mirrors the desktop

| Mobile | Desktop source |
|---|---|
| Project group: chevron, name, `(main)` branch, task count, git badge and project-agent pills; a status dot when folded | `ProjectGroup.tsx` |
| Task card: title, description line, then one row of a git badge (branch icon, ↓behind, +/−) and agent pills; the active task gets `accent` at 15% | `TaskCard.tsx` |
| Agent pill: outline, status dot, agent type in lowercase, `SDK` tag, pending-request count | `SessionBadge.tsx` |
| Status dot: `success` working, `warning` pulsing for attention, `muted-foreground` pulsing for starting | `status-dot.tsx` |
| iPad workspace: task title, branch chip with git numbers, then a tab bar of the task's sessions (status dot, type, SDK/CLI tag, pending count, `+`) | `TaskHeader.tsx`, `TabBar.tsx`, `TabItem.tsx` |
| Type: the system font for UI, JetBrains Mono for code | desktop `global.css` (system font), terminals (JetBrains Mono Nerd Font) |

## Mobile-only parts

- An expanded task (iPhone) lists its tabs as rows: status dot, agent, session name, then "needs approval" / "has a question" / "plan ready" in the warning color, or "working" / "terminal". It also shows the full branch and a New session button. Tapping a row opens the chat.
- CLI sessions appear as pills and tabs too, so the phone shows the same picture as the desktop. Opening one shows "Running in a terminal" (read-only).
- Task titles align with the project name (32 pt from the edge); the chevron sits in a 28 pt column at the left edge. In the app it gets `hitSlop` so its tap area stays 44 pt.
- Machine switcher in the large title, connection line under it.
- Chat, approval, question and plan cards, composer, sheets, pairing and the connection states are carried over from v1.

## Tokens

Only Taskflow theme tokens, as on the desktop; `color-mix()` for tints. Works with all 14 bundled themes and imported ones.
