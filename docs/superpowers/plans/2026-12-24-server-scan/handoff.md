# Handoff: server scan

Keep this short: it is the only state carried between sessions.

## Next step

None: all sections are done, and the final review found no blocker. The chain stopped here for one decision of the owner:

**Tools that clear the environment, such as Turborepo.** `turbo dev` removes `TASKFLOW_SESSION_ID` from what it starts. By the spec's rule ("if that one has no marker, it belongs to nobody") the server isn't listed, its chat stays on "Waiting", and a restart waits for it. The reviewer tried it with turbo 2.11.17; the missing row was confirmed in the code. Suggested rule: a process without a marker takes the one of its nearest marked ancestor, also when its environment can be read. A nested Taskflow's agents set their own marker, so they stay apart. It is a small change in `buildTree` (`agent-servers.ts`) plus a test and the spec's line.

## Status

| # | Section | Status | Commits |
|---|---|---|---|
| 1 | Reading and judging processes | done, reviewed twice | 9dc6151a, b72a44ba, 150e3b30, 5efdc977, 3a473e36, 8028e8b6, 26b4d548 |
| 2 | Removing registration | done, reviewed once (minors only) | f54ff747, a1aa0ddb, 6fc87171 |
| 3 | Service, wiring and popover | done, reviewed once (minors only) | 16127ff1, 5262d477 |
| 4 | Check on real agents | done; final review: 1 major (owner's decision above), 3 minor (2 fixed) | d95744eb, 84c17c1c |

Base commit for the final review: `d3e77a0b19f96ffe9bf3dfce2fa4e459f02c5b4c`. Other work lands on `main` in between, so review the commits listed above, not the plain range.

## Facts

- Agents running under the installed app still get the old prompt and register servers. That goes on until the owner installs a new version, and is no bug.
- Another chain (unsent answers) edits `backend/src/index.ts`, `task-store.ts`, `session-lifecycle.ts` and `sdk-session-manager.ts` on `main` at the same time. Before staging one of them, check that its diff holds only your lines.
- `plainArguments` gives arguments as they are, passwords in addresses included. Only `describeCommand` may be shown.
- The machine can be very busy (load 400 was seen). `lsof` then hits the 2.5 s limit of `runCommand`, and a single scan fails.
- `launch` gives null for a moment while a process replaces itself. For one scan it is a process without arguments, so its command is work.
- A live scan on 2026-12-24 took about 50 ms to judge and 40 ms for `lsof`, and found the two forgotten servers the spec names.
- `createServerScanner` works only in a process that listens on a port itself, as the backend does: `lsof` is asked about it as a control. A script that tries it needs a `Bun.serve`.
- A live scan with the service took 25 to 36 ms and listed five servers left by agents, with folders. It ran outside the backend, so server commands, the chat status and the popover haven't been seen working in the app.
- Run UI component tests from the repo root (`bun test ./packages/ui/...`): the preload is configured there.
- The full backend tests passed, except one CLI test that hit its 5 s limit under load and passes by itself.

## Deviations

Section 1:
- `plainArguments` doesn't shorten paths: a path cut to `server` read as a subcommand.
- Test runners (`pytest`, `jest`, `vitest` and others) are never launchers. By the spec's literal rule `pytest server` was one.
- A shell forked for one part of a pipeline counts as an output filter when only filters run below it. Claude's `grep` always has one, titled `_`.
- Processes in the command's group that lost their parent count as part of the command.
- Stop also takes a launcher that is the whole command, unless it is a shell. The plan left every command root out; the spec only protects the agent's shell.
- An agent CLI that is itself started as a server (`opencode serve` in a chat's command) is listed. Its chat still says "Waiting".
- Names also leave out code after `-e` and the like, passwords in addresses without a scheme, and options inside one argument or title.

Section 2:
- The agent identity test uses `POST /api/tasks/:id/log`, not `POST /api/notifications`: the notification route takes the session from the header as given, so it can't prove that a header can't claim another session.
- Five tests were added for shared CLI behaviour that only the dev server tests had proved: the docs in the CLI help, unset context headers, and the refusal without a project.

Section 3:
- Ports settle by the process that holds them, not by the server they are shown under. Otherwise a listed server went away for 15 seconds when its parent began to listen.
- `devserver:list` passes the data folder gate (`UNGATED_MESSAGES`): it waits for `lsof` now, and would hold up a restart.
- When the owner of a live session can't be read, the process's own marks are used.
- Archived tasks count as existing tasks, so their servers keep their group.
- "2 hours ago" got its own function, `formatRelativeTimeInWords`; notifications keep "2h ago".

Section 4:
- A `nohup … &` server doesn't outlive its command in Codex and Antigravity: they end it themselves. Their servers were checked as a running command instead.
- Codex installed with npm runs below a `node` wrapper, so its servers were missing from "N dev servers will stop" in the restart dialog. Fixed (d95744eb).
- From the final review, fixed in 84c17c1c: a forced restart during a slow scan told a chat that only left a server to continue, and a dev backend started by an agent listed itself.

## What Section 4 checked

2026-12-24, sandboxed backend and the UI in a browser tab:
- Typecheck, lint, backend, shared and UI tests pass. One queue test of the other chain failed once under load and passed 4 of 4 times alone; it sleeps a fixed 15 ms.
- Claude chat with a server: listed 17.6 s after its start, no "Waiting", the restart status doesn't wait for it.
- Work with a server in it, and a two-minute `bun test`: "Waiting" until they ended. Stop on the test's server left the tests running.
- Left over: the row stays after its chat closed and after the backend restarted; Stop ends the process.
- Codex, OpenCode, Antigravity chats and Claude in a terminal: a row for each server, none for the agents. The marker reaches Codex's shells and all of them give a command its own group.
- 20 scans: median 25 ms, at most 47 ms; the event loop was held up for 23 ms at most.

Not checked: Kimi (its CLI has no credential, also outside Taskflow), the restart dialog on screen (only the status it shows), the packaged app, a remote machine with an old version.

## For the owner, at the end

- A finished chat that left a server running still shows "Working · 1 step · Running command" in its transcript, because the command does run. It was so before this work. The chat's status is right.
- A server run by one of Apple's own programs (`/usr/bin/ruby`) leaves the list once the shell above it has ended: macOS hides whose it is. Homebrew, pyenv, Node and Bun aren't affected.
- The restart dialog still says "dev server", the list "Running servers".
- OpenCode's servers aren't counted in "N dev servers will stop": they run below its own `serve` process. They are listed.
- `~/.config/taskflow/dev-servers-*.json` and `taskflow-cli-devserver-commands.md` can be deleted once the new version is installed.

- An agent terminal in the master workspace that is closed within about 25 seconds of starting a server: the server isn't listed, because nobody saw whose it was in time. Chats aren't affected.
- `POST /api/notifications` believes the session named in its header, also from an SDK chat with its own token. It was so before this work and wasn't changed.
- A script with a server word as its first argument (`node scripts/e2e.js server`, `python3 run_tests.py server`) counts as a launcher, as the spec says. If it starts a server and has no other child, its chat counts as finished, a restart doesn't wait for it, and Stop ends the script. The reviewer suggests accepting only `manage.py`-style commands there; `node cli.js dev` would then stay "Waiting".
