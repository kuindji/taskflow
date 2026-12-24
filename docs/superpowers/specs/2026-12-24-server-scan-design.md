# Running servers found by a scan: design

Date: 2026-12-24
Status: design approved in chat; this document written from it
Replaces: `2026-10-11-dev-servers-design.md` (agents declared their servers)

## Why

Agents had to register each server they started. That costs context in every session, and a server nobody registered stayed invisible. On 2026-12-24 a Taskflow dev backend and an OpenCode test server had been left running for hours, and neither was in the list.

## Goals

- Agents declare nothing. The prompt, the CLI and the docs say nothing about servers.
- The desktop list shows every server an agent of this Taskflow started, also after its chat or shell ended.
- Name, port, folder and age come from the process itself.
- A chat that only left a server running still counts as finished, and doesn't hold up a restart.

## Non-goals

- Windows and Linux. Backends there return an empty list.
- Processes that don't listen on a TCP port.
- HTTP probes, page titles, opening a server from the list, a phone or TUI list.
- A manual way to add, name or hide a server.

## Approaches

1. **Scan, no registration (picked).** Every agent process inherits `TASKFLOW_SESSION_ID`. Costs no context and misses nothing that listens.
2. **Scan plus registration for good names.** Keeps the context cost. Rejected by the owner.
3. **A command proxy.** Misses servers started inside scripts.
4. **t3code's waiting rule** (a background command never counts as waiting unless the agent calls a tool). Swaps one declaration for another, and a forgotten call means a restart can kill a running test.

## Facts checked on this Mac

- `sysctl(KERN_PROCARGS2)` through `bun:ffi` reads arguments and environment. 634 processes take 13 ms.
- For Apple's own binaries (`/bin/zsh`, `/bin/bash`, `/bin/sh`) macOS returns the arguments and an **empty environment**.
- An agent CLI is a direct child of the backend and leads its own process group. Its stdio MCP servers share that group. Claude gives each shell command a group of its own. A live `codex exec` did the same and passed the marker on. Codex in an SDK chat, OpenCode, Kimi and Antigravity are not checked yet (plan, Section 4).
- Apps an agent opened (Docker Desktop, UsageTray) carry the marker too.
- The Claude driver is the only one that reports background work.

## Design

### Whose process is it

- A process belongs to the session in its own `TASKFLOW_SESSION_ID`.
- Without that marker it belongs to the session of its nearest ancestor that has one: Apple's binaries hide their environment, and tools such as Turborepo clear it (owner's decision, 2026-12-24). The search ends at the agent, so a backend's own marker never counts. With no marker above it, it belongs to nobody. Neither does what an agent CLI itself starts with a readable environment without the marker, nor what runs below that: Codex starts its MCP servers so.
- The owner shown is the session's current owner (a chat can move to another task). Once the session has ended, the task and project IDs in the environment are used, when this backend still has that task or project. A master workspace session has neither ID; its owner is the one last seen for that session, or the one in the closed chats. A server whose owner can't be found this way belongs to another Taskflow instance and is left out.

### What counts as a server

A process that belongs to a session, listens on TCP, and has kept the same port for **15 seconds**. Left out:

- the agent CLI and everything in its process group (its MCP servers), while the agent runs;
- an agent CLI's own helper: a process named like an agent CLI whose parent is one too, anywhere below a running agent;
- browsers an agent drives (`--remote-debugging-port`);
- apps in `/Applications`;
- shared daemons: `adb`, `watchman`, the `agent-device` daemon, the Gradle and Kotlin daemons, `opencode serve --service`.

If a listening process has a listening descendant, they are one server with all their ports.

### What a chat waits for

A background command is a **server command** when it holds at least one listening process, and every other process in it is one of these:

- a descendant of a listening process;
- a **launcher** above one:
  - a shell with `-c`, also combined (`-lc`, `-ec`);
  - a package runner: `npm`, `pnpm`, `yarn`, `bun run <script name>`, `npx`, `bunx`, `uv run`, `poetry run`, `go run`, `cargo run`;
  - a wrapper: `env`, `dotenv`, `cross-env`, `caffeinate`, `nodemon`, `turbo`, `concurrently`, `tsx`, `node --watch`;
  - a program whose **subcommand** is `dev`, `serve`, `server`, `start`, `preview`, `watch`, `runserver` or `storybook`. The subcommand is the first plain argument after the program or its script file (`next dev`, `manage.py runserver`). `bun test server` has the subcommand `test` and is work;
- an output filter (`tee`, `cat`, `tail`, `head`, `grep`, `ugrep`, `sed`, `awk`).

Anything else above or beside the server is work, such as `playwright test`, `pytest` or a shell running a script file. An agent CLI in the command makes it work, unless it runs below a listening process (a chat inside a Taskflow dev app). An automated browser, an app or a daemon isn't listed, but counts as a listening process here, so it doesn't keep a chat waiting.

A command counts only once it has kept this shape for 15 seconds in every scan, and stops counting at the first scan that says otherwise. Otherwise a script caught between two steps would report "finished" twice. Each server command takes one command off the chat's background work, as registered servers did. A restart asks for a fresh scan; if that fails or takes over 500 ms, no command counts as a server and the restart waits.

Anything unclear stays work. Known results:

- A command that runs a server plus a separate watcher shows as "Waiting". So does a server started through a script file (`./dev.sh`), and `docker compose up`, which has no listening process of its own.
- When `nodemon` restarts its server during a scan, the chat can go back to "Waiting" for 15 seconds and report "finished" a second time.
- A single process that keeps one port open for over 15 seconds and is really a test counts as a server.
- For about 15 seconds after a server starts, its chat still says "Waiting", so the "finished" signal can come that much later.

### When it scans

Every 10 seconds while a client is connected or any chat, scheduled ones included, reports background commands, sooner when a new port is about to reach 15 seconds, and when a client asks for the list (on connect, and each time the popover opens). A failed scan keeps the previous list.

### Names

- **Command:** the program and its leading plain arguments, up to the first option. For `node`, `bun`, `deno`, `python` and `ruby` running a file from `node_modules`, the tool's name replaces the interpreter: `expo start`, `vite`, `next dev`. Otherwise the script is kept, relative to its folder: `bun run src/index.ts`. Options are never shown, because they can hold keys, and an argument with `://` is cut to its scheme and host.
- **Second line:** `:8086 · apps/journal · 2 hours ago`. The folder is relative to the task's worktree or the project, left out when it is that root, and starts with `~` when outside both.
- **Header:** "Running servers". Empty: "No servers running". Groups stay as they are; servers from the master workspace go under "Master".

### Stop

Stop ends the server and the launchers above it that have no other child (`bun run start`), but not the agent's own shell, and never anything that isn't a launcher. Start times guard against a reused PID, as now.

### Removed

The prompt paragraph, `taskflow-cli devserver` in both CLIs, its doc, the `/api/dev-servers` routes and the saved list.
