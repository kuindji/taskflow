# Handoff

## Status

- Spec approved by the owner on 2026-12-22. Kimi's update method was corrected afterwards, when testing showed `kimi upgrade` needs a terminal.
- Built-in SDK bumped to 0.3.355: `bd0d0176`.
- Plan written 2026-12-22 and approved by the owner: Opus implements, Sol reviews, chained Taskflow sessions (`chain.md`). Codex plan review round 1: 18 findings, checked against the code and all fixed in the plan. Two were narrowed: Windows gets no update button instead of its own launcher design, and the shared `PATH` stays fixed until a restart, which the Node message says.
- Sections 1–5: not started.

- Plan review done on 2026-12-22, three rounds with Sol: 18, 11 and 6 findings, all confirmed and fixed. The last fixes (lock changes under one mutex, `isUpdating` instead of a passed exclusion, a last session count just before `go`, one worker in the SDK store) were checked against the code but not sent to Sol again, because none changed a design. The section reviews cover them.

**Next step:** Section 1 (`01-checking.md`), all three tasks, then its review.

Update this file at the end of each section: what is done, commit hashes, anything that differs from the plan.

## Read first

The plan index, then only your section's file, then the parts of the spec it covers.

## Facts

- t3code clone: `/tmp/t3code-upstream.6pRZ/repo` at `7d71ff40` (deleted in 5.4). If it is gone, shallow-clone `https://github.com/pingdotgg/t3code` into a new empty temporary folder. Useful: `packages/provider-core/src/server/maintenanceResolver.ts`, `apps/server/src/provider/providerMaintenanceRunner.ts`, `apps/server/src/provider/Drivers/ClaudeMaintenance.ts`, `apps/server/src/provider/antigravityCliRelease.ts`.
- **Sandbox recipe for updates.** Run installers with a throwaway home and npm prefix, under a profile that blocks writes to the real ones:
  ```
  (version 1)(allow default)(deny file-write* (subpath "/Users") (subpath "/opt") (subpath "/usr/local") (subpath "/Applications") (subpath "/Library"))
  env -i HOME=$R/home TMPDIR=$R PATH=$R/npm/bin:$R/home/.local/bin:$NODE_BIN:/usr/bin:/bin npm_config_prefix=$R/npm npm_config_cache=$R/cache sandbox-exec -f $R/p.sb <command> </dev/null
  ```
  `$R` is a `mktemp -d` folder under `/private/tmp`. Four installs took 1.6 GB: delete it when done.
- Tested that way on 2026-12-22, no terminal: Codex, OpenCode and Claude updated themselves; Kimi's install script worked and left a `kimi.bak`; `kimi upgrade` printed a manual command and exited 0; Pi 0.74.2 exited 1 with a Node message. Older versions used: `@openai/codex@0.178.0`, `@opencode/cli@2.6.5`, `claude install 2.1.350`, and a copy of the owner's Kimi 0.29.2.
- OpenCode prints a spinner with ANSI cursor codes even without a terminal.
- `Bun.Archive` unpacked the SDK tarball inside a compiled binary, and a compiled binary imported `sdk.mjs` from disk in 97 ms.
- SDK `0.3.N` names Claude Code `2.1.N`: checked for 341, 345, 350, 354, 355.
- Sandboxed dev backend: `TASKFLOW_CONFIG_DIR` + `TASKFLOW_PORT_FILE`. A bare `TASKFLOW_DEV` shares the owner's real data.
- Desktop UI in a browser: `VITE_BACKEND_TOKEN` (line 2 of the port file) and `TASKFLOW_UI_ORIGINS=http://localhost:<port>` on the backend.
- `mock.module` leaks between test files: run React component tests one file at a time.
- The provider limits plan (TSK-32) also edits `SidebarToolbar.tsx`, `index.ts` and `constants.ts` on `main`. The updates button stays left-most.
- Never bring an app to the front while testing.

- The start gate in 2.2 was tried in a shell on 2026-12-22: with `go` the command keeps its arguments and runs; without it, exit 125 and nothing runs.

## Log
