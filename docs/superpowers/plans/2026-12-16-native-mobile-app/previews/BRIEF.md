# Design brief: Taskflow mobile (iPhone + iPad)

Two designers each produce an independent set of interactive HTML mockups from this brief. The owner compares them and picks one, or mixes parts of both, before the native app is planned. Work only in your own folder (`previews/<your-name>/`). Do not open the other designer's folder.

Read the frontend-design skill first and follow it: `/Users/kuindji/.claude/plugins/cache/anthropic-plugin-directory/frontend-design/1.1.1-2495147df4e7/skills/frontend-design/SKILL.md`.

## The product

Taskflow is a desktop app (Electron) that its owner, a solo developer, uses all day to run coding agents: Claude, Codex, OpenCode, Kimi, Antigravity, and Pi. Work is organized as **projects**. Each project has **tasks**, a task usually has its own **git worktree** on a branch, and agents run as **sessions** inside a task, or directly on a project.

The mobile app is a native iOS app for iPhone and iPad (React Native, so anything you design must be buildable with plain RN views; no web-only effects). It connects over Tailscale to **one machine at a time** (Macs or Linux boxes running Taskflow) and lets the owner:

- see an overview: projects, their tasks, each worktree's git state (branch, commits behind, +added / −deleted lines), and **which agents are running where**, with their status (working, waiting for you, starting)
- open an agent session and talk to it: streaming replies with markdown and code, a work log of tool calls (commands run, files read and edited, searches), command output, approval requests ("Allow `bun test`?"), questions the agent asks, proposed plans, a text composer, interrupt and force stop
- continue on the phone a session that was started on the desktop, then go back to the desktop
- start a new session in a task (pick an agent), and create a new task
- see sessions that run in a terminal (CLI mode) as read-only rows: "running in a terminal on studio-mac"
- get an in-app banner while the app is open when an agent needs them or finishes its turn

The audience is one person: an experienced developer who lives in terminals and editor themes, who checks on agents from the couch, a café, or the iPad on the desk next to the Mac. The primary job of the app: **glance at what's running and unblock the agent that's waiting**, then go deeper into a conversation when needed.

Out of scope, so don't design them: voice input, a model picker, file browser, diffs, pull requests, git actions, push notifications, a terminal view.

## Hard constraint: Taskflow themes

The app must use Taskflow's own theme system, not a palette of your own. `previews/themes.js` sets `window.TASKFLOW_THEMES`: 14 bundled themes (all dark), each with derived tokens (`css["--background"]`, `--foreground`, `--card`, `--popover`, `--primary`, `--secondary`, `--accent`, `--muted`, `--muted-foreground`, `--destructive`, `--success`, `--warning`, `--info`, `--border`, `--input`, `--ring`, `--sidebar-*`, `--chart-1..5`, and their `-foreground` pairs) plus the raw 16 ANSI colors. The desktop UI is built only from these tokens.

- Load `../themes.js` and apply the chosen theme's tokens as CSS variables. Every color in your design comes from these tokens, or is derived from them (opacity, `color-mix`). No hard-coded hex colors.
- Include a theme switcher (outside the device frames) listing all 14 themes. The design has to look right in every one of them, so check several: Catppuccin Mocha, Gruvbox Dark, Tokyo Night, Ayu Dark, Rosé Pine.
- Users can import their own themes too, so the design can't depend on any specific hue.

Typography is yours to choose. Any typeface must have a license that lets it be bundled in an iOS app (e.g. OFL); say which. You may load it from Google Fonts for the mockup. The desktop app uses Fira Code / JetBrains Mono Nerd Font for terminals.

Don't copy T3 Code's mobile look. The owner said its designs are fine, but they want a design of Taskflow's own.

## What to deliver

`previews/<your-name>/index.html` (+ css/js files beside it), static, opened directly from disk or from a static server. No build step. On one page:

1. **iPhone frame (390 × 844, portrait)**, with clickable navigation between:
   - **Overview / sidebar**: a machine switcher (studio-mac connected, a second machine "build-linux" saved), projects → tasks → worktree git state → running sessions with status, badges where an agent is waiting
   - **Task**: worktree state, its sessions (SDK chats and a CLI terminal row), "New session"
   - **Session chat**: streaming assistant reply with markdown and a code block, collapsed and expanded work log, command output, a pending approval card, a question card with options, a proposed plan card, composer with Send / Interrupt (after 10 s Interrupt becomes Force stop)
   - **New session sheet** (pick an agent) and **New task sheet** (title, project, worktree on/off)
   - **Pairing**: scan a QR code, or type the host and code; saved machines list
   - **States**: can't reach the machine (Tailscale off), device revoked (re-pair this machine), interrupted session with Resume / Close, the in-app alert banner
2. **iPad frame (1366 × 1024, landscape)** showing the two-pane layout: overview on the left, the session chat on the right.

Use realistic content: projects like `taskflow`, `mailtray`, `pen-icons`; tasks like "TSK-11 Mobile companion", "Fix FSEvents hang on wake", "Pen icon fit"; branches like `task/mobile-companion-app-plan`; agents and real-looking commands (`bun test packages/backend`, `git status`), file paths, and plausible agent replies.

Quality floor: safe areas and the home indicator respected, tap targets ≥ 44 pt, text inputs ≥ 16 px, nothing overflows horizontally, works in every theme. Add a short `NOTES.md` in your folder: the token system you chose, the typefaces and their licenses, and the one idea that makes this design Taskflow's.
