# Handoff

## Status

- Spec approved by the owner on 2026-12-22. Kimi's update method was corrected afterwards, when testing showed `kimi upgrade` needs a terminal.
- Built-in SDK bumped to 0.3.355: `bd0d0176`.
- Plan written 2026-12-22 and approved by the owner: Opus implements, Sol reviews, chained Taskflow sessions (`chain.md`). Codex plan review round 1: 18 findings, checked against the code and all fixed in the plan. Two were narrowed: Windows gets no update button instead of its own launcher design, and the shared `PATH` stays fixed until a restart, which the Node message says.
- **Section 1: done** on 2026-12-22 (`76e53a3c`, `b00a3c39`, `ab81df1e`, review fixes `ef4ff60b`, `eb5dc7ef`, `b278c32b`). Three rounds with Sol: 6, 6 and 4 findings; no high or medium one is left.
- **Section 2: done** on 2026-12-22 (`d0851bc8`, `7c69e734`, `39b95804`, review fixes `92b90843`, `be4aa7a5`, `773c8ae7`, `3967796b`, `5027b1b4`, `5de3443e`). Five rounds with Sol: 5, 2, 2, 2 and 1 medium findings, never a high one. Eight were confirmed and fixed; the other four are under "From Section 2", with why. `5de3443e` (start after the signal handlers) came after the last round.
- **Section 3: done** on 2026-12-22 (`c6b158ed`, `0916d94a`, review fixes `3311e51e`, `6559020c`, `df51fe24`). Four rounds with Sol: 3, 2, 2 and 0 medium findings, never a high one; all seven fixed. All 157 UI test files pass.
- **Section 4: done** on 2026-12-22 (`12be09f3`, `63094e51`, `f70a841e`, review fixes `3a332485`, `ca16e8ea`, `66998655`). Three rounds with Sol, the first over Sections 1–3 as a whole as well: 2, 1 and 2 medium findings, never a high one. Two were confirmed and fixed; the others are under "From Section 4", with why. Type check and lint are clean. The backend and shared suites had failures on the overloaded Mac; every failed file passes alone, except the known `startFlow` one. The UI did not change, so its suite was not run again.
- **Section 5: done** on 2026-12-22 (`8e8803dc`, `408befac`, `8c68cf24`, review fixes `320a69e4`, `7dfd8e28`, `1983adcc`, `73df328d`, `4dc92ef3`, `ed8accb6`). Seven rounds with Sol: one high finding in the first (a hanging SDK blocked the retry), then only medium and low ones, nearly all about two backends or a CLI downgrade overlapping with a check. The confirmed high and medium ones are fixed, each with a test that failed first. Sol graded two of those left alone as medium; they are marked under "From Section 5", with why. Type check and lint are clean, and the `sdk` tests pass on the last commit (492). The other backend, shared and UI suites ran before the review fixes, which only touch the store, the driver and `index.ts`. Their failures were the known `startFlow` one, and timing ones that pass alone.

- Plan review done on 2026-12-22, three rounds with Sol: 18, 11 and 6 findings, all confirmed and fixed. The last fixes (lock changes under one mutex, `isUpdating` instead of a passed exclusion, a last session count just before `go`, one worker in the SDK store) were checked against the code but not sent to Sol again, because none changed a design. The section reviews cover them.

**Next step:** none for an agent. This is the gate at the end of Section 5: the owner tries it, and asks for the merge, version bump and push. What to try and what the merge needs is under "For the owner" and "At the merge".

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

## From Section 4

Tried through the UI on throwaway installs, macOS, no terminal:

| | Result |
|---|---|
| Claude 2.1.350 → 2.1.355, Codex 0.178.0 → 0.179.0, OpenCode 2.6.5 → 2.6.7, Kimi 0.29.2 → 2.10.2 | `Updated to …`, and `--version` agrees |
| Update all with Codex and OpenCode outdated | both updated, one after the other |
| Backend killed (`SIGKILL`) during Codex, stopped (`SIGTERM`) during OpenCode | installer finished, `Updating…` after the restart, then the row cleared; the lock was gone. What was still waiting is forgotten, as planned |
| Pi 0.74.2 on Node 22.14.0 | the Node reason, and no icon when nothing else is outdated |
| Pi 0.74.2 → 1.11.0 on Node 22.24.0 | updated, detected, sessions start |

- **Antigravity: not tried.** There is no older build: the storage bucket can't be listed and t3code has only a made-up version. `agy update` was only seen answering "already on the latest version".
- **Pi 1.11.0 and Kimi 2.10.2 with Taskflow:** model lists, CLI sessions with a first prompt, resume after a backend restart, and a Kimi SDK session with prompts all work. No sign-in was used: both talked to a small local OpenAI-compatible server (`~/.pi/agent/models.json`; `[providers.x] type = "openai"` in Kimi's `config.toml`). Real Kimi models were not tried.

Fixed here:
- Update commands no longer see `npm_config_user_agent`, `npm_execpath` and the like. Under a `bun run` backend, Codex took them for its own package manager and tried `bun install -g`.
- The probes around an update wait 30 seconds for `--version`, not 5: Kimi took up to 6 on a busy Mac.
- Kimi's first prompt is typed only once its terminal accepts pastes (`?2004h`). Kimi 2 dropped earlier input; the old one could too.
- Kimi 2 names the folder `cwd` in `state.json`, not `workDir`; without this its terminal sessions could not be resumed.
- No installer starts once the backend is shutting down.

**For the owner, not fixed:** in a Kimi SDK chat a shell command that asks for approval offers only "deny" ("Cannot approve shell command before the peer reports the actual command"). Kimi sends the command as text (`{"command":"…"}` in the `tool_call` content) and `rawInput` only after approval. Kimi 0.29.2 does the same, so updating doesn't cause it. Seen with the local model server.

Left alone: Kimi's first prompt can be lost if it switches pastes off again within milliseconds of a timer (recorded starts of both versions never switch them off); a terminal that accepts pastes only after 10 seconds and then never falls silent gets the prompt after 60; keys typed by the user before the prompt goes in join it; a Codex in a custom Bun global folder updates through npm, as it does from a terminal; an old Update button can show for a moment after a reconnect, and the backend refuses it.

The owner's real Kimi went from 0.29.2 to 2.10.2 at 18:46 that day through Kimi's own background updater, started by another agent's session in `/private/tmp/tf-s2/ki`, not by this work.

Testing notes: allow `ps` in the sandbox profile (`(allow process-exec (with no-sandbox) (literal "/bin/ps"))`), or the lock has no start times and closing sessions fails. Give the sandbox its own Node: the owner's Node folder also holds their real `opencode` and `pi`. `SHELL=/bin/sh` spares tests the slow login shell. On this Mac under load, suites fail on 5-second limits; rerun the failed files with `--timeout 20000`.

## From Section 5

Code: `packages/backend/src/services/sdk/claude-sdk-store.ts`; the choice and the retry in `claude-driver.ts` (`start`, `startOn`, `failStartup`); wiring in `index.ts`; `CLAUDE_SDK_INFO` in `handlers/provider-updates.ts`; `components/settings/sections/ClaudeSdkRow.tsx`. Fake Claude queries moved to `packages/backend/tests/fake-claude-query.ts`.

Differences from the plan:
- `taskflow.json` beside each download also keeps the Claude Code version from npm's manifest, so the match can be checked again after a restart.
- When the CLI is older than the active SDK, that SDK is dropped at once, before a replacement is looked for.
- A stored SDK that fits is used before npm is asked.
- `bad.json` is read again before a version is activated, restored or gone back to, because another backend may have added to it.
- The backend passes the settings file's `useBuiltInSdk` to the store at each Claude launch, check and info request. Settings are shared between backends, and only the one that saves them gets the event.
- A failed start waits for the read loop no longer than `stopTimeoutMs`. Without the limit a hanging SDK blocked the retry on the built-in one.
- A download that doesn't import is skipped until the next restart, not for good.

Tried with a compiled backend whose built-in SDK was 0.3.341, in a sandbox, with the real CLI 2.1.355:

| | Result |
|---|---|
| Following | on 0.3.355 after about 15 seconds |
| Session on the downloaded SDK (Haiku) | prompt, tool approval, image, interrupt, and resume after a backend restart all work |
| Downloaded SDK that throws, that throws after spawning Claude, or that fails after Claude has started; new and resumed sessions | the session runs on the built-in SDK, the version is in `bad.json`, the first Claude process is gone |
| `useBuiltInSdk` changed straight in `settings.json` | built-in at once, and back on 0.3.355 within a second after turning it off |

The table is from `320a69e4`. After the later store fixes, the store alone was run against the real npm on `ed8accb6`: follow, downgrade, upgrade, restart and a bad mark all chose the right version.

One first run of the "throws" case answered "Not logged in · Please run /login". It did not come back in two repeats or in any other run, and the cause is not known.

Left alone (low, or not reachable):
- A wish that was replaced during its download may still be recorded. It is checked at every load and never switched to.
- The settings row can be wrong for a moment after reconnecting to an older backend.
- The switch in Settings can be out of date after another backend changes it, like every other shared setting.
- Records without `claudeCodeVersion` are taken by checksum only. Only an unreleased commit wrote those.
- Sol: medium. An SDK marked bad during the one small write that records it as the fallback leaves the record without a usable fallback. The running backend keeps the module it has loaded, and a restarted one uses the built-in SDK, so sessions start either way.
- Sol: medium. After a CLI downgrade that installed its own SDK, then an upgrade to a version whose SDK is not stored, a backend that can't reach npm stays on the SDK of the downgrade although a slightly newer one is stored. Sessions work, and the next check with npm corrects it.
- Going back to an SDK that another backend has marked bad lasts until `bad.json` is read, a few milliseconds. A session started in between retries on the built-in SDK.

Testing notes: run UI tests from the repo root, or `pen-icons` doesn't resolve. Oxlint ignores worktrees: use a copy of `.oxlintrc.json` without that ignore, on TypeScript files only. The SDK hides the pid of a wrapped Claude process; read it with `ps`.

## For the owner

- Desktop: the updates icon in the sidebar's bottom toolbar with a real CLI update, and Settings → Claude → `Use built-in SDK`. The row there names the version in use.
- Not tried by anyone: updating Antigravity. No older build exists.
- Not fixed: Kimi SDK chats offer only "deny" for shell commands that ask for approval (see "From Section 4").

## At the merge

`main` now has the provider limits (TSK-32). A trial merge on 2026-12-22 conflicts in `packages/backend/src/index.ts`, `packages/backend/src/services/runtime-detector.ts`, `packages/shared/src/constants.ts` and `packages/ui/src/lib/test-ws-server.ts`.

`main` reads Claude's limits with `createClaudeReader()`, which uses the built-in SDK's `query`. After merging, pass it the store's: `createClaudeReader({ queryFn: (args) => claudeSdkStore.active().query(args) })`. The store must be created before it. The reader has no retry on the built-in SDK, so a broken download would fail a reading, until a session start marks that version bad.

## Facts

- The t3code clone (`7d71ff40`) was deleted in 5.4. If you need it again, shallow-clone `https://github.com/pingdotgg/t3code` into a new empty temporary folder. Useful: `packages/provider-core/src/server/maintenanceResolver.ts`, `apps/server/src/provider/providerMaintenanceRunner.ts`, `apps/server/src/provider/Drivers/ClaudeMaintenance.ts`, `apps/server/src/provider/antigravityCliRelease.ts`.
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
