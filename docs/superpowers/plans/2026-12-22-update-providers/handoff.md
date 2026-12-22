# Handoff

## Status

- Spec approved by the owner on 2026-12-22. Kimi's update method was corrected afterwards, when testing showed `kimi upgrade` needs a terminal.
- Built-in SDK bumped to 0.3.355: `bd0d0176`.
- Plan written 2026-12-22 and approved by the owner: Opus implements, Sol reviews, chained Taskflow sessions (`chain.md`). Codex plan review round 1: 18 findings, checked against the code and all fixed in the plan. Two were narrowed: Windows gets no update button instead of its own launcher design, and the shared `PATH` stays fixed until a restart, which the Node message says.
- **Section 1: done** on 2026-12-22 (`76e53a3c`, `b00a3c39`, `ab81df1e`, review fixes `ef4ff60b`, `eb5dc7ef`, `b278c32b`). Three rounds with Sol: 6, 6 and 4 findings; no high or medium one is left.
- **Section 2: done** on 2026-12-22 (`d0851bc8`, `7c69e734`, `39b95804`, review fixes `92b90843`, `be4aa7a5`, `773c8ae7`, `3967796b`, `5027b1b4`, `5de3443e`). Five rounds with Sol: 5, 2, 2, 2 and 1 medium findings, never a high one. Eight were confirmed and fixed; the other four are under "From Section 2", with why. `5de3443e` (start after the signal handlers) came after the last round.
- **Section 3: done** on 2026-12-22 (`c6b158ed`, `0916d94a`, review fixes `3311e51e`, `6559020c`, `df51fe24`). Four rounds with Sol: 3, 2, 2 and 0 medium findings, never a high one; all seven fixed. All 157 UI test files pass.
- Sections 4 and 5: not started.

- Plan review done on 2026-12-22, three rounds with Sol: 18, 11 and 6 findings, all confirmed and fixed. The last fixes (lock changes under one mutex, `isUpdating` instead of a passed exclusion, a last session count just before `go`, one worker in the SDK store) were checked against the code but not sent to Sol again, because none changed a design. The section reviews cover them.

**Next step:** Section 4 (`04-part-1-check.md`), all its tasks, then its review. Mind its gate in `chain.md`.

Update this file at the end of each section: what is done, commit hashes, anything that differs from the plan.

## Read first

The plan index, then only your section's file, then the parts of the spec it covers.

## From Section 1

Code: `packages/backend/src/services/provider-updates/provider-definitions.ts` and `provider-checker.ts`.

Differences from the plan:
- `ProviderCheck.command` is set only when the row is `available`.
- `check()` rejects if a probe throws, after storing the other agents; the next run still works. Catch it in timers.
- A timed-out probe keeps the known version only when the CLI's path is unchanged. With no readable version, the row is `unknown` with `latest: null` and nothing is looked up; the known answer stays cached, also while a CLI is missing.
- A `#!` path counts as the CLI's Node only when its file name is `node`, so `/bin/sh` wrappers don't.
- `getRuntimeVersion`'s 5-second limit now covers the process exit too: one hanging CLI would have stopped every later check.
- `availableAgentTypes(agents)` in `runtime-detector.ts` replaces the copies both route files made at startup.

Low findings left alone: `1.2.3-rc.foo..1` still reads as `1.2.3-rc`; the Kimi tests assume a POSIX host; a CLI can vanish between the availability check and the launch.

## From Section 2

Code, same folder: `update-lock.ts`, `update-runner.ts`, `provider-update-service.ts` (wired in `index.ts`); requests in `handlers/provider-updates.ts`; `countLiveSessionsByAgent` in `session-lifecycle.ts`.

For the desktop:
- `PROVIDER_UPDATES_LIST` is both the request and the broadcast, `{ providers }` in both. `AGENTS_LIST` is now broadcast too, with `{ agents }`.
- The first list after a start can be empty, or hold only a row another backend is updating (`installed: ""`). The first check starts after 10 seconds.
- A row whose CLI is gone stays while it has a `run`, as `unknown`: a `failed` row is not always one that can be retried. Offer Update or Retry only when `availability` is `available`.
- Results (`updated`, `failed`, `confirm`) leave after 10 minutes, or with the next update.

For Section 5: `onChecked(listener)` returns its removal; `reportVersion(type, version)` takes raw version text.

Differences from the plan:
- The lock record names the backend **and** the installer, and holds while either lives. With only the installer in it, a second backend could take the lock while the first one still read the result.
- A lock that could not be released is removed by the next tick.
- The checker's `isUpdating` may be async: the service reads the lock again before and after each probe. `refresh` takes an optional `isObsolete`, asked before it stores anything.
- `pid-alive.ts` holds the process check that was private to `sim/ios-lock.ts`.

Known and left alone (low): Retry on a CLI whose version can't be read probes it again and fails with `Could not read the installed version.`, as planned; a lock file that can't be read doesn't stop a check; a session that registers in the instant between the last count and `go` is not asked about; the shared `acquireFileMutationLock` can let two waiters in when its holder died inside it a minute before; another backend's update that starts and ends within one probe leaves an old row until the next check. Backends with different `TASKFLOW_CONFIG_DIR`s don't share the lock, as the spec has it.

Tried in a sandboxed backend with a fake `codex` in `<config dir>/bin`, which comes first in `buildShellPath()`: a safe way to run an update from the UI. Check that the row shows the fake's version before updating.

## From Section 3

Code: `packages/ui/src/stores/provider-update-store.ts`, `components/sidebar/ProviderUpdatesPopover.tsx`, `hooks/useLiveBackendIds.ts` (also used by `DevServerPopover`). `per-backend-cache.ts` has `set`; `test-ws-server.ts` answers an `Error` as a failed request.

Differences from the plan:
- An `updated` or `confirm` row that can start also has `Update`, by the one rule for starting.
- `Update all` with one row to start shows the one-row dialog. Several questions queue up, one dialog at a time. A machine that goes offline leaves the question.
- The failure text scrolls inside six lines instead of being cut, so all of it can be read and copied.
- The bottom toolbar's buttons shrink (`TaskSidebar.tsx`): with this icon, eight no longer fit at the narrowest sidebar and Settings was pushed out. TSK-32's extra button fits the same way.

Left alone (low): a double click whose second answer comes after Cancel asks again; the focus falls to the page after two late questions in a row, or when the list closes and its icon goes with it; a broadcast sent just before a list reply wins over it until the next one, within 2 seconds.

Looking at the UI: `playwright-core` in a temporary folder with `channel: "chrome"`, headless, never comes to the front. `import("/src/stores/<store>.ts")` inside the page gives the app's own store, so any row state can be set. Put fakes of all six CLIs in the sandbox's `<config dir>/bin`, so no click can reach a real one. A fake Codex needs a version below npm's `latest`, which is a `0.x` one.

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

- `flow-runner.test.ts` "pauses and marks the action failed if session launch fails" always fails, before this branch too: line 168 lacks an `await`. Tests that wait for file-system events (`wiki-index.test.ts`) can time out when the Mac is busy; run them again alone.
- `stdio-bridge.test.ts` only passes when run from the repo root.
- Runner tests ask the user's login shell for its `PATH` once; on a busy Mac that took 47 seconds.
- Full backend and shared suites in under a minute: run `packages/backend/src`, four quarters of `packages/backend/tests/services`, and the rest of `packages/backend/tests` with `packages/shared` as six parallel `bun test` processes.

## Log
