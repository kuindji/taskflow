# Handoff

**State (2026-12-23):** all five sections built, reviewed (Codex, two rounds) and tried for real. Branch `task/combined-tsk-62-and-tsk-55-tasks`, not pushed or merged; main has moved on since, also in the phone's New session code (master workspace), so the merge needs a look there. Tasks: TSK-62 (sections 1 to 4), TSK-55 (section 5).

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

## How background chats end

- A scheduled chat's slot is free again only when its agent stopped, or after three failed tries to stop it. A terminal's slot is free once it was told to stop, as on main.
- A failed turn ends a scheduled chat with that error: nobody sees it to go on with it. A flow step's chat is visible, so there the step stays open.
- After a restart, a flow step's chat gets its instructions again when it is resumed. If it was closed instead, "Resume" on the flow starts the step again.
- The phone may tap an action only once the machine answered this opening of the sheet.

## Tried for real

A sandbox backend (`TASKFLOW_CONFIG_DIR`, `TASKFLOW_DEV_PORT`, no `TASKFLOW_DEV`, or schedules are refused): a two-step SDK flow and an SDK schedule with "Run now", both into history, the schedule run unseen meanwhile. On an iPhone and an iPad simulator (`TASKFLOW_DEV=1`, so pairing works): actions listed and started; with the reply lost, "Try again" opened the chat that already ran.

## Left for later

- A finished terminal's move into history isn't counted by the restart gate, as on main.
- A hidden schedule chat closed by hand is recorded as "Agent exited unexpectedly with code 0".
