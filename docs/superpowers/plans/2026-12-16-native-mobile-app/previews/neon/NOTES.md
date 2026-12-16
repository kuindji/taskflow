# Taskflow Mobile Design Notes (Neon)

## Token system on top of `themes.js`

All colors come strictly from `window.TASKFLOW_THEMES` with zero hardcoded hex values. Inspecting all 14 bundled themes revealed three cross-theme edge cases that break naive token binding:

1. **Equal card/background pairs** (Gruvbox Dark, Night Owl, One Dark, Rosé Pine all set `--card` equal to `--background`).
2. **Light selection tokens** (Deus maps `--border`, `--muted`, `--popover`, and `--secondary` to `#eaeaea`, which washes out dark surfaces and hairlines if used directly).
3. **Low-contrast muted ink** (Nordic, Tokyo Night, and One Dark have `--muted-foreground` ratios under 2:1 against `--background`).

To stay faithful to any bundled or user-imported dark theme without depending on any specific hue, the mobile UI derives a small React Native-translatable ladder via `color-mix()` (alpha-blended fills in RN):

- **Surfaces**: `--tf-bg` (`--background`), recessed `--tf-well` (`62% --dialog-shell / --background`), elevated `--tf-surface` (`5.5% --foreground` over `--background`), `--tf-surface-2` (`9.5%`), and iPad left pane `--tf-rail` (`80% --sidebar-background / --dialog-shell`).
- **Hairlines & spine**: `--tf-line` (`11% --foreground` over `--background`) and `--tf-line-strong` (`20%`).
- **Text inks**: `--tf-ink` (`--foreground`), `--tf-ink-2` (`72%`), and `--tf-ink-3` (`50%`) — keeping secondary labels legible across every theme.
- **Semantic washes & actions**: primary buttons use `--primary` / `--primary-foreground` (guaranteed high contrast in all 14 themes); waiting, working, destructive, and plan states use 13–14% tinted washes paired with 42–48% borders and foreground-lifted semantic ink. Code syntax highlighting uses each theme's `ansi` palette.

## Typefaces and licenses

- **IBM Plex Sans** (400, 500, 600, 700) — **SIL Open Font License 1.1** (bundleable in iOS apps). Used in sentence case for navigation, task titles, conversation prose, and controls.
- **JetBrains Mono** (400, 500, 600) — **SIL Open Font License 1.1** (bundleable in iOS apps), matching the Taskflow desktop terminal typeface. Reserved strictly for code-native tokens: project/file paths, git branch names, diff stats, shell commands, pairing codes, and code blocks.

## The one idea that makes this Taskflow's

**The Attention Dock paired with the Worktree Ledger.**

Most mobile AI apps treat conversations as a flat inbox of chat bubbles. Taskflow is an orchestrator of parallel coding agents across git worktrees on a remote machine, where most phone check-ins exist to unblock a waiting agent.

- **Attention Dock ("Waiting for you")**: Every session blocked on an approval, question, or proposed plan surfaces in a single pinned queue at the top of the overview (and the iPad left rail) with a one-tap jump directly to the blocking card.
- **Worktree Ledger**: Below the dock, projects and tasks sit on open hairline rows connected by a continuous vertical branch spine showing live branch names, commits behind, `+added / −deleted` counts, active SDK sessions, and read-only CLI terminal rows without wrapping everything in generic SaaS cards.
- **Elevation encodes action**: Inside a session, prose flows full-width on `--background`, user prompts anchor the stream with a left accent rule, and tool logs collapse inline. Only human-in-the-loop cards (approvals, questions, proposed plans) rise onto an elevated surface with a semantic left rail.
