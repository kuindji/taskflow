# Handoff: server scan

Keep this short: it is the only state carried between sessions.

## Next step

Section 2: `02-remove-registration.md`.

## Status

| # | Section | Status | Commits |
|---|---|---|---|
| 1 | Reading and judging processes | done, reviewed twice | 9dc6151a, b72a44ba, 150e3b30, 5efdc977, 3a473e36, 8028e8b6, 26b4d548 |
| 2 | Removing registration | not started | |
| 3 | Service, wiring and popover | not started | |
| 4 | Check on real agents | not started | |

Base commit for the final review: `d3e77a0b19f96ffe9bf3dfce2fa4e459f02c5b4c`. Other work lands on `main` in between, so review the commits listed above, not the plain range.

## Facts

- Between Sections 2 and 3 the popover is empty and a chat with a server says "Waiting". Don't release in between.
- Agents running under the installed app still get the old prompt and register servers. That goes on until the owner installs a new version, and is no bug.
- Section 1's code is used by its tests only, until Section 3. `agent-servers.ts` exports the types `FoundServer` and `SessionMark`; export others when something uses them.
- `plainArguments` gives arguments as they are, passwords in addresses included. Only `describeCommand` may be shown.
- The machine can be very busy (load 400 was seen). `lsof` then hits the 2.5 s limit of `runCommand`, and a single scan fails.
- `launch` gives null for a moment while a process replaces itself. For one scan it is a process without arguments, so its command is work.
- A live scan on 2026-12-24 took about 50 ms to judge and 40 ms for `lsof`, and found the two forgotten servers the spec names.

## Deviations

Section 1:
- `plainArguments` doesn't shorten paths: a path cut to `server` read as a subcommand.
- Test runners (`pytest`, `jest`, `vitest` and others) are never launchers. By the spec's literal rule `pytest server` was one.
- A shell forked for one part of a pipeline counts as an output filter when only filters run below it. Claude's `grep` always has one, titled `_`.
- Processes in the command's group that lost their parent count as part of the command.
- Stop also takes a launcher that is the whole command, unless it is a shell. The plan left every command root out; the spec only protects the agent's shell.
- An agent CLI that is itself started as a server (`opencode serve` in a chat's command) is listed. Its chat still says "Waiting".
- Names also leave out code after `-e` and the like, passwords in addresses without a scheme, and options inside one argument or title.

## For the owner, at the end

- A script with a server word as its first argument (`node scripts/e2e.js server`, `python3 run_tests.py server`) counts as a launcher, as the spec says. If it starts a server and has no other child, its chat counts as finished, a restart doesn't wait for it, and Stop ends the script. The reviewer suggests accepting only `manage.py`-style commands there; `node cli.js dev` would then stay "Waiting".
