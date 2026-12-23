# Update providers

TaskTray: TSK-28.

Status: approved by the owner on 2026-12-22.

"My call" marks a choice the owner has not made. Everything else is the owner's
request, the owner's decision, or how the code works today.

## Why

Agent CLIs fall behind their latest release, and updating them today means opening a
terminal on each machine. t3code updates them from its UI; the owner wants the same in
Taskflow. On 2026-12-22 this Mac had OpenCode 2.0.29 (latest 2.6.6), Pi 0.74.2 (1.11.0)
and Kimi 0.29.2 (2.10.2).

The Claude Agent SDK is compiled into the backend, so it falls behind the installed
`claude` between Taskflow releases. The owner wants it to follow the CLI without one.

## Goals

- Part 1: a desktop sidebar icon that lists outdated agent CLIs on every connected
  machine and updates them.
- Part 2: Claude SDK sessions use the SDK version made for the installed `claude`.

Part 1 ships first and works without Part 2.

## Non-goals

- Automatic CLI updates, installing a missing CLI, choosing a version, or downgrading.
- Any UI in the mobile app or the TUI.
- Running updates on Windows. An outdated CLI there says which command to run by hand
  (my call, after the plan review).
- Updating Taskflow itself, or Cursor, Grok and other CLIs Taskflow does not run.
- Following SDKs for other agents. They run through their CLI, so Part 1 covers them.

## Part 1: updating CLIs

### Checking

Each backend checks the CLIs `detectAgents()` finds: `claude`, `codex`, `opencode`,
`pi`, `kimi`, `agy`. It compares the installed version with the latest one:

| Agent | Latest version from | Update command |
|---|---|---|
| Claude, native install | `https://downloads.claude.ai/claude-code-releases/<channel>` | `claude update` |
| Claude, other installs | npm `@anthropic-ai/claude-code` | `claude update` |
| Codex | npm `@openai/codex` | `codex update` |
| OpenCode | npm `@opencode/cli` for v2, `opencode-ai` for v1 | `opencode upgrade` |
| Pi | npm `@earendil-works/pi-coding-agent` | `pi update --self` |
| Kimi, native install | `https://code.kimi.com/kimi-code/latest` | Kimi's own install script (below) |
| Kimi, other installs | npm `@moonshot-ai/kimi-code` | none: update by hand |
| Antigravity | the updater manifest t3code reads (`antigravityCliRelease.ts`) | `agy update` |

- `<channel>` is `autoUpdatesChannel` from Claude's settings, `latest` by default.
- Checks run shortly after startup without delaying it, every 6 hours, and when the list
  opens if the last check is over 10 minutes old (my call on both times).
- An agent is outdated only when both versions parse and the installed one is lower. A
  failed lookup keeps the last good answer and shows nothing by itself.
- `kimi upgrade` only updates after a prompt answered in a terminal; otherwise it prints a
  manual command and exits 0. For a native macOS or Linux install, Taskflow runs the
  command that prompt runs: `curl -fsSL https://code.kimi.com/kimi-code/install.sh | bash`,
  told not to edit shell files. Native means the vendor's default folder, `~/.kimi-code`. Any other Kimi install
  shows "Update it in a terminal with kimi upgrade" and has no button (my call).
- Lookups send only the package name or manifest URL.
- An update that cannot work here is **blocked**, not available (my call). When a CLI runs
  on Node and the latest package's `engines.node` rules out the Node it runs on, the row
  says so, asks for a Taskflow restart after Node is updated, and has no button. Pi is in this state on this Mac: 1.11.0 needs Node 22.19 and
  the only Node installed is 22.14.0. Standalone binaries are not checked.

### Icon

- It is the left-most button of `SidebarToolbar`, before Actions and Flows. The provider
  limits work (TSK-32) adds a button to the same group; this one stays left of it.
- Hidden when no update is available, like t3code. It stays while the list is open or an
  update runs. Blocked updates neither show the icon nor count; they appear in the list
  when something else opens it.
- A badge shows how many updates are available across attached machines. During an update
  the icon spins.

### List

Clicking opens a popover, following `DevServerPopover`:

```
Provider updates                      [Update all]
MacBook
  OpenCode   2.0.29 -> 2.6.6              [Update]
             2 sessions running
  Pi         0.74.2 -> 1.11.0
             Needs Node 22.19 or newer (this machine uses 22.14.0)
Mac mini
  Claude     Updating...
  Kimi       0.29.2 -> 2.10.2             [Retry]
             Update failed: <last lines of output>
```

- Machine headings appear only when more than one machine is attached (my call).
- A finished row says `Updated to <version>` until the list closes.
- A machine that is offline, or whose backend is too old to answer, is left out.

### Running sessions

The owner chose to warn and then allow.

- The row shows how many live sessions of that agent this backend runs, CLI and SDK,
  including idle ones.
- **Update** on such a row asks first: "2 OpenCode sessions are running. Updating replaces
  files they may be using." **Update all** asks once and names every affected agent.
- Nothing is stopped or restarted. Running sessions keep the old version where the
  installer allows it; new sessions use the new one.
- The backend counts again when the request arrives. It counts once more when a waiting update's
  turn comes. If sessions started since the user was asked, nothing runs and the UI asks
  again (my call).
- The count covers one backend. A dev backend or a terminal outside Taskflow using the
  same CLI is not counted.

### Running an update

- The backend runs the detected executable with its own update command, the same `PATH`
  detection used, and no stdin, so a prompt ends instead of hanging.
- One update at a time per machine. Others wait and show `Waiting...`. The lock is a file
  in the config base directory naming the installer's process, because `main` and dev
  backends share these CLIs and an installer can outlive the backend that started it. A
  backend that finds a live installer shows that agent as updating, then detects again.
- No timeout: killing an installer can leave a CLI half replaced. For the same reason a
  backend shutdown does not kill it. Client disconnects don't affect it.
- Afterwards the backend detects the agent again and refreshes the shared agent list, so
  Settings and new sessions see the new version.
- Success means the installed version is now higher. A zero exit code with the same
  version is reported as "still on <version>" with the output.
- State lives in the backend and is broadcast, so every desktop window agrees. Mobile
  clients are not allowed to call the new messages.

## Part 2: the SDK follows the CLI

### Matching

SDK `0.3.N` is made for Claude Code `2.1.N`; its npm manifest names it in
`claudeCodeVersion`. This held for all six versions checked on 2026-12-22.

- When the backend sees a new `claude` version (startup, the 6-hour check, after an
  update, or a changed version reported by a session), it looks for the SDK whose
  `claudeCodeVersion` equals it, else the newest one below it.
- It only moves up from the built-in SDK and stays in the same `0.3` line. An older CLI
  uses the built-in SDK, as today. A `0.4` needs a Taskflow release (my call: the driver
  is written against this line).

### Download and storage

- Download the npm tarball, check it against the manifest's `integrity`, and write only
  `sdk.mjs`, `package.json` and the licence. `sdk.mjs` imports nothing but Node
  built-ins.
- Store it in `<config base dir>/claude-sdk/<version>/`, written to a temporary folder
  and renamed. Not in the data directory: that one can be moved to a synced folder, and
  executable code should not travel between machines.
- Keep the version in use and the previous one. `main` and dev backends share this folder,
  so each records its choice there and cleanup skips a version any of them has chosen.
- The checksum catches a damaged download. It does not protect against a compromised npm
  package; that trust is the same as for the SDK we build with.

### Use

- `ClaudeSdkDriver` uses one runtime function, `query`, already injectable as `queryFn`.
  The active `query` is chosen when a session starts. Running sessions keep theirs.
- Downloads happen in the background and never delay a session. Until one is ready,
  sessions use the current SDK.
- If a download, checksum or import fails, the current SDK stays and the next check
  tries again.
- If a new session on a downloaded SDK fails before `initializationResult()` resolves, the
  same start is tried once more with the built-in SDK. If that works, the downloaded
  version is marked bad on disk and stays unused until a newer match exists. If both fail,
  the cause is something else (sign-in, a missing transcript) and nothing is marked. A user
  abort is never retried.
- Settings, Claude section: **Use built-in SDK**, off by default. It applies to new
  sessions and stops downloads. The hint shows which SDK version is active.

## Approaches

**Part 1**
1. *Run each CLI's own update command* (picked). Small, and the CLI knows how it was
   installed. An unusual install shows the CLI's own error.
2. Port t3code's installer detection. Handles more setups, at about 1,700 lines to
   maintain.
3. Open a terminal with the command. Simplest, but no clear result.

For running sessions: block (t3code), *warn then allow* (picked by the owner), or wait
until they finish.

**Part 2**
1. *Download the matching SDK and load it from disk* (picked).
2. Bump the SDK only in Taskflow releases. No new risk, but it is what falls behind.
3. Talk to `claude` directly without the SDK. No version to match, but it means
   maintaining our own copy of the protocol.

## Risks

- A followed SDK is a combination nobody tested. The fallback catches a session that
  cannot start, not a subtle change in messages; the switch is for that.
- Pi and Kimi are a major version behind, and Taskflow parses their output and drives Kimi
  over ACP. Before Part 1 ships, Pi 1.x and Kimi 2.x are tried with Taskflow in throwaway
  installs. Small breakages are fixed here; larger ones become their own tasks, reported
  to the owner before release (my call).
- Kimi's script is remote code run as the user. It is the vendor's documented installer and
  what `kimi upgrade` itself runs.

## Already done

- `bd0d0176` bumps the built-in SDK from 0.3.341 to 0.3.355, matching the installed CLI.
  SDK tests, type check and compiled build pass; one live query succeeded.
- Update commands tried without a terminal on throwaway installs on 2026-12-22: Codex
  0.178.0 -> 0.179.0, OpenCode 2.6.5 -> 2.6.7, Claude 2.1.350 -> 2.1.355 and Kimi's script
  0.29.2 -> 2.10.2 all worked. Antigravity was already current, so only its "latest"
  answer was seen. Pi refused because of its Node version.
- Spike: a compiled Bun binary imported 0.3.355's `sdk.mjs` from disk in 97 ms and found
  `query`. No session ran that way yet.

## Testing

- Unit tests with fake lookups, processes and clocks: version comparison, OpenCode's
  package choice, blocked updates, queueing, the lock left by another backend, unchanged
  version, failed lookup, the session recount, SDK matching, bad checksum, the built-in
  retry and bad mark, cleanup.
- UI tests for the icon's visibility, count, confirmations and row states.
- By hand: update throwaway installs of each CLI; run a real Claude SDK session through
  a downloaded SDK in the compiled backend.

## Left to the builder

Message and type names, file layout, exact wording, the icon glyph, and how the agent
list is refreshed in place. Code ported from t3code keeps its attribution comment.
