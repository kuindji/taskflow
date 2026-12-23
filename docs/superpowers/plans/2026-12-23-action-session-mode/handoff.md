# Handoff

**State (2026-12-23):** spec approved in chat, plan written and corrected after two Codex reviews, section 1 built. Branch `task/combined-tsk-62-and-tsk-55-tasks`, worktree of the same name. Tasks: TSK-62 (sections 1 to 4), TSK-55 (section 5), both in progress in TaskTray.

## Gotchas

- `resolveEffectiveMode` in `session-lifecycle.ts` is where CLI is forced today, for flows and internal runs.
- An SDK close goes through `closeClientSession`; `ptyManager.close` does nothing for a chat.
- `FlowRunner` holds a non-reentrant owner lock while launching and closing.
- Background work a restart must wait for goes through `dataDirGate.track`.
- Run tests from the repo root, UI component tests one file at a time (`mock.module` leaks).
- Oxlint ignores `.worktrees`: lint with a copy of the config without that ignore.
- `bun fmt` only on your own paths.
- `bun.lock` was already changed by `bun install` (version 0.20.3): leave it out of these commits.

## Review findings not taken (same behaviour as CLI)

- `taskflow-cli notify` from a hidden run still notifies.
- The schedule list still names the running session.
- A scheduled run still brings an archived project back.
- A client on this machine that knows a hidden run's id can still open it, like a hidden terminal.
- A hidden chat that ends before anything was sent leaves no history entry, like any other unused chat.

## Final checks

Typecheck, lint, the test files named in each section, one review of the whole branch, then a real run: a two-step SDK flow, and an SDK schedule with "Run now".
