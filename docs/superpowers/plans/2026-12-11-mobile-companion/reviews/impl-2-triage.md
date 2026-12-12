# Section 2 implementation review triage (`impl-2-review.md`)

Reviewer: `gpt-6.2-sol` (Codex Mode A, `impl-2-review.md`).

| # | Severity | Finding | Verdict | Action |
|---|---|---|---|---|
| 1 | P1 | Wait for Claude startup before publishing resumed sessions (`claude-driver.ts`) | Confirmed | Await `queryRuntime.initializationResult()` (raced against `ctx.signal` and early exit) before `start()` resolves; reject cleanly without firing `onExit` on startup/resume failure so `session-lifecycle.ts` preserves interrupted `SessionRef` and `.sdk.jsonl`. |
| 2 | P1 | Capture the process tree before closing Claude (`claude-driver.ts`) | Confirmed | Stop the recorded child process tree via `stopProcessTree` BEFORE closing `promptQueue`, aborting `queryAbortController`, or calling `queryRuntime.close()` in `interrupt({ force: true })`, `close()`, and failed-startup cleanup. |
| 3 | P2 | Keep queued prompts aligned with Claude's actual turns (`claude-driver.ts`) | Confirmed | Buffer follow-up prompts inside the driver while a turn is active and push the next `SDKUserMessage` to Claude only after the current turn's `result` arrives; clear pending prompts on interrupt/close/exit. |
| 4 | P2 | Report per-turn usage separately from session totals (`claude-driver.ts`) | Confirmed | Attach per-turn `msg.usage` (plus incremental cost delta when baseline is known, omitted on first turn after resume) to `turn.completed`, and emit cumulative `modelUsage` + `total_cost_usd` on `session.usage` after `turn.completed`. |
| 5 | P2 | Preserve Grep matches returned in content mode (`claude-driver.ts`) | Confirmed | Inspect `structured.mode` and `structured.content` before `structured.filenames` in `parseSearchMatches` so content-mode Grep results with empty `filenames` preserve line matches and previews. |
| 6 | P2 | Publish permission mode changes reported during a turn (`claude-driver.ts`) | Confirmed | Handle `type === "system" && subtype === "status"` with `permissionMode` and emit `session.config` whenever the effective permission mode changes mid-turn. |

## Round 2 (`impl-2-review-2.md`)

Reviewer: `gpt-6.2-sol` (Codex Mode A, `impl-2-review-2.md`).

| # | Severity | Finding | Verdict | Action |
|---|---|---|---|---|
| 1 | P1 | Wait for confirmed process-tree teardown before closing (`claude-driver.ts`) | Confirmed | Share a single in-flight tree-stop promise across `close()` and `interrupt({ force: true })`, align default stopper grace (`700ms` term + `400ms` kill) strictly within `SdkSessionManager`'s `1500ms` close budget, propagate stopper failures from `close()`, and clear `closePromise` on failure so retries run cleanly. |
| 2 | P2 | Bound the Claude initialization handshake (`claude-driver.ts`) | Confirmed | Add configurable `initTimeoutMs` (default `20_000` ms, below the 30 s client RPC timeout) to the `initializationResult()` race so stalled startup tears down the child tree and rejects `start()`. |
| 3 | P2 | Publish config changes that succeed before a later field fails (`claude-driver.ts`) | Confirmed | Emit `session.config` in a `finally` block inside `setConfig` whenever at least one field applied before a subsequent field rejected. |
| 4 | P2 | Keep message-local usage out of cumulative session totals (`claude-driver.ts`) | Confirmed | Track cumulative baseline usage separately from live per-message stream deltas so `message_start`/`message_delta` never regress or overwrite cumulative `session.usage` across turns or resumed sessions. |
| 5 | P2 | Report Claude file overwrites as edits (`claude-driver.ts`) | Confirmed | Reconcile `file_change` items against `tool_use_result` (`type: "update"` -> `operation: "edit"`, `structuredPatch`/`gitDiff` diff + additions/deletions, clearing stale full-file counts when a patch is unavailable). |
| 6 | P3 | Preserve valid file paths in Grep count results (`claude-driver.ts`) | Confirmed | Handle `mode === "count"` separately from `mode === "content"` by preferring `structured.filenames` or stripping the trailing `:count` suffix and summing counts into `totalMatches`. |

## Round 3 (`impl-2-review-3.md`)

Reviewer: `gpt-6.2-sol` (Codex Mode A, `impl-2-review-3.md`).

| # | Severity | Finding | Verdict | Action |
|---|---|---|---|---|
| 1 | P1 | Stub process teardown in the launcher unit test (`claude-driver.test.ts`) | Confirmed | Inject fake `stopProcessTree` into both launcher fixtures (and verify every test using `createFakeChild` injects `stopProcessTree`) so fabricated PIDs never touch the real OS process table. |
| 2 | P1 | Await the active tree stop even after Claude exits (`claude-driver.ts`) | Confirmed | Check `inFlightTreeStop` BEFORE `childExited` in `stopRecordedProcessTree` so an overlapping `close()` or owner removal always awaits the active descendant teardown. |
| 3 | P1 | Require tree-stop confirmation after a close timeout (`sdk-session-manager.ts`) | Confirmed | When `handle.close()` times out and fallback `stopProcess(pid)` returns `gone`/`reused`, await the original `handle.close()` promise (bounded by `stopTimeoutMs`) before accepting teardown, failing if it rejects or still times out. |
| 4 | P2 | Report the result of the original forced interrupt (`sdk-session-manager.ts`) | Confirmed | When `handle.interrupt({ force: true })` exceeds the 250 ms fast-path race and fallback `stopProcess(pid)` returns `gone`, await the original `handle.interrupt` promise (bounded by `stopTimeoutMs`) so a >250 ms tree stop succeeds instead of throwing a false timeout. |
| 5 | P2 | Keep background commands running until they settle (`claude-driver.ts`) | Confirmed | When a `Bash` `tool_result` includes `tool_use_result.backgroundTaskId`, keep `command_execution` in `"running"` status (`exitCode: null`), correlate `backgroundTaskId -> toolUseId`, and settle the item on `system/task_notification`. |
| 6 | P2 | Scope graceful interrupts to the turn they target (`claude-driver.ts`) | Confirmed | Replace global `interruptRequested` boolean with turn-scoped `interruptedTurnId` (cleared when idle or on next turn start) plus `forceInterrupted`, preferring explicit `terminal_reason` abort signals. |
| 7 | P3 | Preserve Windows paths in Grep content results (`claude-driver.ts`) | Confirmed | Update `parseSearchLines` regex to `/^((?:[A-Za-z]:)?[^:]+):(\d+):(.*)$/` so Windows drive letters (`C:\repo\file.ts:42:match`) parse path, line, and preview intact. |

## Round 4 (`impl-2-review-4.md`)

Reviewer: `gpt-6.2-sol` (Codex Mode A, `impl-2-review-4.md`).

| # | Severity | Finding | Verdict | Action |
|---|---|---|---|---|
| 1 | P1 | Defer forced-interrupt exit callbacks until the tree stops (`claude-driver.ts`) | Confirmed | In `consumeLoop`, await any `inFlightTreeStop` before calling `notifyExit`, and suppress `notifyExit` if tree teardown failed so the session remains registered for teardown/retry. |
| 2 | P2 | Preserve unconfirmed teardown across close retries (`claude-driver.ts`) | Confirmed | Record `treeStopFailedError` when `stopProcessTree` fails; never let `childExited` or a subsequent `"gone"` lookup convert an unconfirmed teardown into success on retry. |
| 3 | P2 | Settle background commands when their subagent finishes (`claude-driver.ts`) | Confirmed | Track `backgroundEndsWithFinalResponse: true` commands by their owning `parent_tool_use_id` and settle them when that subagent's `tool_result` arrives (or if still running on turn completion). |
| 4 | P3 | Keep Grep context rows from becoming file paths (`claude-driver.ts`) | Confirmed | In Grep content mode, skip `--` group separators and context rows (`path-line-text`) so only real match rows become `SdkFileSearchMatch` entries with valid paths. |

## Round 5 (`impl-2-review-5.md`)

Reviewer: `gpt-6.2-sol` (Codex Mode A, `impl-2-review-5.md`).

| # | Severity | Finding | Verdict | Action |
|---|---|---|---|---|
| 1 | P1 | Await the stopper that captured Claude's full process tree (`sdk-session-manager.ts`, `claude-driver.ts`, `types.ts`) | Confirmed | Add optional `managesProcessTree?: boolean` on `SdkDriverHandle` (set `true` on `ClaudeSdkDriver`). When `true`, `SdkSessionManager.interrupt({ force: true })` and `stopSession()` await the driver's single tree-stop operation directly instead of racing a second `stopProcess(pid)` that can miss reparented descendants and falsely report `"stopped"`. |
| 2 | P2 | Reconcile stopped background commands when resuming (`claude-driver.ts`, `sdk-session-manager.ts`) | Confirmed | When `system/task_notification` arrives for a shell command `tool_use_id` not in the fresh driver's `toolItemsById` (post-resume), emit a reconciliation `command_execution` upsert and have `SdkSessionManager` merge it into the hydrated `command_execution` item (preserving original `command`, `cwd`, `turnId`, `createdAt`, and prior `output`). |
| 3 | P2 | Do not report terminated background commands as successful (`claude-driver.ts`) | Confirmed | When settling `backgroundEndsWithFinalResponse: true` commands on subagent/turn finish, mark them `status: "failed"`, `exitCode: null`, with output noting the command was stopped when its parent task finished (never `completed` / exit code `0`). |
| 4 | P3 | Distinguish Grep context rows from numbered matches (`claude-driver.ts`) | Confirmed | In Grep content mode, detect context rows (`path-line-text`, including previews containing timestamps like `10:15:00`) before accepting a match row so context rows never become bogus match paths while filenames containing `-12-` still parse cleanly. |

## Round 6 (`impl-2-review-6.md`)

Reviewer: `gpt-6.2-sol` (Codex Mode A, `impl-2-review-6.md`).

| # | Severity | Finding | Verdict | Action |
|---|---|---|---|---|
| 1 | P2 | Preserve non-command tool records when resuming (`sdk-session-manager.ts`) | Confirmed | In `normalizeUpsertEvent`, reconcile minimal post-resume `command_execution` upserts (`command === ""`) against hydrated `command_execution` (or `tool_call`, preserving `toolName`/`inputSummary`/`inputJson`), and drop if the stored item is any other kind so non-command history is never overwritten. |
| 2 | P2 | Scrub the inherited Claude effort override (`claude-driver.ts`) | Confirmed | Add `CLAUDE_CODE_EFFORT_LEVEL` to `SCRUBBED_INHERITED_ENV_KEYS`. |
| 3 | P2 | Publish model resets as explicit config changes (`claude-driver.ts`, `sdk-session-manager.ts`) | Confirmed | Emit explicit `model: ""` on model reset in `setConfig` so it survives JSON serialization/replay, and clear `session.config.model` in `SdkSessionManager` when `event.config.model === ""`. |
| 4 | P3 | Preserve Grep matches without line numbers (`claude-driver.ts`) | Confirmed | In Grep content mode (`-n: false`), parse unnumbered `path:preview` rows (including Windows drive letters) into `{ path, preview }` instead of storing the whole row as `path`. |

## Round 7 (`impl-2-review-7.md`)

Reviewer: `gpt-6.2-sol` (Codex Mode A, `impl-2-review-7.md`).

| # | Severity | Finding | Verdict | Action |
|---|---|---|---|---|
| 1 | P1 | Await Claude's process-tree teardown when cancelling startup (`session-lifecycle.ts`, `claude-driver.ts`, `types.ts`) | Confirmed | Add `managesProcessTree?: boolean` on `SdkSessionDriver` (set `true` on `ClaudeSdkDriver`); on startup cancellation in `session-lifecycle.ts`, skip racing `forceStopPid`, await `startPromise` settling (so `ClaudeSdkDriver`'s `stopRecordedProcessTree()` finishes before `inFlight.done` resolves), and surface any startup teardown failure in `drainOwnerSessionsForRemoval`. |
| 2 | P1 | Keep background subagent events from blocking new prompts (`claude-driver.ts`) | Confirmed | Resolve turn IDs for messages with `parent_tool_use_id !== null` from the originating tool item (or last turn) WITHOUT calling `ensureActiveTurn()` or setting `activeTurnId`, so late background subagent events never block follow-up prompts. |
| 3 | P2 | Show the full command on PowerShell approval requests (`claude-driver.ts`) | Confirmed | Route `"PowerShell"` alongside `"Bash"` in both `classifyApprovalTool` (`requestKind: "command"`, `command: input.command`) and `buildToolItem` (`kind: "command_execution"`). |
| 4 | P2 | Parse unnumbered Grep results using the requested output format (`claude-driver.ts`) | Confirmed | Record `input["-n"] !== false` per Grep `toolUseId` and pass `lineNumbers` into `parseSearchMatches`/`parseSearchLines`; when `lineNumbers === false`, skip numbered/context regexes and parse unnumbered `path:preview` rows directly. |

## Round 8 (`impl-2-review-8.md`)

Reviewer: `gpt-6.2-sol` (Codex Mode A, `impl-2-review-8.md`).

| # | Severity | Finding | Verdict | Action |
|---|---|---|---|---|
| 1 | P1 | Match Claude results to the prompts they answer (`claude-driver.ts`) | Confirmed | Stamp `uuid: turnId` on outgoing `SDKUserMessage` prompts; track `activePromptUuid` and producer UUID support (`user_message_uuid`/`user_message_uuids`/`queued_turn_count`/`result_index`); keep non-matching background-notification turns and results from completing `activeTurnId` or releasing `pendingPrompts`, and route their items to a separate background turn ID. |
| 2 | P2 | Keep force-stop retryable when process discovery fails (`claude-driver.ts`) | Confirmed | In `interrupt({ force: true })`, check `if (!stopResult.ok) throw new Error(stopResult.error)` BEFORE closing `promptQueue`, aborting `queryAbortController`, calling `queryRuntime.close()`, or setting `closed = true`, so the Claude parent stays alive and teardown retries invoke `stopProcessTree` again. |
| 3 | P2 | Retain failed startup teardown for session close (`session-lifecycle.ts`) | Confirmed | Retain failed startup teardowns in `failedStartupTeardowns` (both `SdkStartupTeardownError` from `startPromise` and `lateHandle.close()` failures with a retry closure); check and surface/retry them in `closeClientSession` and `drainOwnerSessionsForRemoval` before allowing Phase 3 to delete `SessionRef` and `.sdk.jsonl`. |
| 4 | P2 | Ship the upstream MIT notice with the adapted resolver (`THIRD_PARTY_LICENSES.md`, `electron/package.json`) | Confirmed | Add repo-root `THIRD_PARTY_LICENSES.md` containing the full upstream `t3code` MIT License copyright and permission notice (`Copyright (c) 2026 T3 Tools Inc.`, commit `33ee8713bd5d177395588e7016f64c027e4b4c8c`) and bundle it via `build.extraResources` in `electron/package.json`. |
| 5 | P3 | Keep unnumbered Grep context out of the match list (`claude-driver.ts`) | Confirmed | In `parseSearchLines` for `isContentMode && !lineNumbers`, skip lines without a `:` match delimiter after an optional Windows drive prefix and filter context rows whose preview text contains a colon (using both `structured.filenames` prefix checks and basename/extension heuristics). |

## Round 9 (`impl-2-review-9.md`)

Reviewer: `gpt-6.2-sol` (Codex Mode A, `impl-2-review-9.md`).

| # | Severity | Finding | Verdict | Action |
|---|---|---|---|---|
| 1 | P2 | Prevent resume while prior Claude teardown is unresolved (`session-lifecycle.ts`, `claude-driver.ts`) | Confirmed | Keep the Claude parent alive and attach `retryTeardown` onto `SdkStartupTeardownError` when startup tree-stop fails in `ClaudeSdkDriver.start()`; store `retry` in `failedStartupTeardowns` and run `assertNoFailedStartupTeardown(sessionId)` at the start of `resumeSession()` before launching any replacement process. |
| 2 | P2 | Keep the first background reply out of the pending prompt (`claude-driver.ts`) | Confirmed | Buffer ambiguous root frames on the first unstamped turn (before producer UUID support or legacy mode is known) until a stamped frame or `result` resolves whether the turn belongs to `activeTurnId` or a separate background turn ID, then flush with the resolved `turnId`. |
| 3 | P2 | Clear the interrupt flag when force-stop fails (`claude-driver.ts`) | Confirmed | Restore `forceInterrupted` to its prior value if `stopRecordedProcessTree()` fails in `interrupt({ force: true })` (and clear on `dispatchPromptTurn`), so subsequent successful turns on the still-open session are never misreported as `"interrupted"`. |
| 4 | P3 | Preserve confirmed filenames in unnumbered Grep results (`claude-driver.ts`) | Confirmed | Accept exact `knownFilenames.has(split.path)` matches before running the unnumbered context heuristic, and require a stem character before `.ext-` (`/[^./\\]\.[A-Za-z0-9]{1,10}-/`) so dotfiles like `.env-local` are preserved even without `filenames`. |

## Round 10 (`impl-2-review-10.md`)

Reviewer: `gpt-6.2-sol` (Codex Mode A, `impl-2-review-10.md`).

| # | Severity | Finding | Verdict | Action |
|---|---|---|---|---|
| 1 | P2 | Attach Claude slash-command replies to their prompt turn (`claude-driver.ts`) | Confirmed | Defer unstamped root frames into `AMBIGUOUS_TURN_ID` whenever `activePromptUuid !== null && !producerIsLegacyNoUuid && !currentTurnMatchedActivePrompt && !currentTurnMismatchPrompt` (even after `producerEchoesPromptUuid` is true), so local slash commands like `/cost` sent after an earlier UUID-echoed turn are buffered until `result` (`local_command` / matching `user_message_uuid`) flushes them under `activeTurnId`, while unstamped background-notification turns still flush under a separate background turn ID. |
| 2 | P2 | Retry failed teardown for unpublished sessions on owner removal (`session-lifecycle.ts`) | Confirmed | Record `ownerKeys` (`[inFlight.ownerKey, ...(inFlight.extraOwnerKeys ?? [])]`) on each `failedStartupTeardowns` entry and include every matching `sessionId` in `drainOwnerSessionsForRemoval` so retrying archive/delete/remove retries teardown for unpublished failed launches until confirmed stopped. |

## Round 11 (`impl-2-review-11.md`)

Reviewer: `gpt-6.2-sol` (Codex Mode A, `impl-2-review-11.md`).

| # | Severity | Finding | Verdict | Action |
|---|---|---|---|---|
| 1 | P2 | Retain failed teardown after a publication rollback (`session-lifecycle.ts`) | Confirmed | Catch `manager.stopSession(sessionId)` failures during publication rollback for `managesProcessTree` drivers, set `inFlight.teardownError`, and record a retryable entry (`retry: () => manager.stopSession(sessionId)`, `ownerKeys`) in `failedStartupTeardowns`. |
| 2 | P2 | Bound the wait for Claude process-tree teardown (`sdk-session-manager.ts`, `claude-driver.ts`, `process-stopper.ts`) | Confirmed | Bound `runCommand` subprocesses in `process-stopper.ts`, bound `stopRecordedProcessTree` in `ClaudeSdkDriver` with `stopTimeoutMs` (clearing `inFlightTreeStop` and preserving parent on timeout for retry), and bound `managesProcessTree` `close()` / `interrupt({ force: true })` waits in `SdkSessionManager` (`managedStopTimeoutMs`), retaining the session for retry on timeout without treating the tree as stopped. |
| 3 | P2 | Render Claude's local slash-command output (`claude-driver.ts`) | Confirmed | Handle `msg.type === "system" && msg.subtype === "local_command_output"` by normalizing non-empty `msg.content` into an `assistant_message` item attributed via `resolveTurnIdForMessage(null)` / `emitEvent` so it attaches to the matching slash-command prompt turn. |
| 4 | P2 | Preserve final output from background commands (`claude-driver.ts`) | Confirmed | In `system/task_notification`, read the bounded tail of `msg.output_file` (when present and readable) and include it in the settled `command_execution` item's `output` (for both live and post-resume reconciled commands). |

## Round 12 (`impl-2-review-12.md`)

Reviewer: `gpt-6.2-sol` (Codex Mode A, `impl-2-review-12.md`).

| # | Severity | Finding | Verdict | Action |
|---|---|---|---|---|
| 1 | P2 | Preserve teardown confirmation after a stop timeout (`claude-driver.ts`) | Confirmed | Keep in-flight `stopProcessTree` operations alive in `pendingStopOps` after an RPC deadline timeout so a late `{ status: "stopped" }` flips `treeStopConfirmed = true` and clears `treeStopFailedError`; when `childExited` is true on retry, await the pending operation instead of returning the stale cached timeout. |
| 2 | P2 | Retry unpublished Claude teardowns during shutdown (`session-lifecycle.ts`) | Confirmed | In `prepareForShutdown()` `finally`, retry every retained entry in `failedStartupTeardowns` alongside `sdkSessionManager?.stopAllSessions()` before draining `sessionQueue`. |
| 3 | P3 | Preserve numbered Grep matches in hyphenated filenames (`claude-driver.ts`) | Confirmed | Record `hasContext` (`-A`/`-B`/`-C`/`context` > 0) alongside `lineNumbers` per Grep `toolUseId`; skip context-row filtering when `!hasContext`, and when `hasContext` is true in numbered content mode, accept exact `knownFilenames.has(grepMatch[1])` matches before running the context heuristic. |

## Round 13 (`impl-2-review-13.md`)

Reviewer: `gpt-6.2-sol` (Codex Mode A, `impl-2-review-13.md`).

| # | Severity | Finding | Verdict | Action |
|---|---|---|---|---|
| 1 | P2 | Leave time for Claude teardown before Electron kills the backend (`electron/src/backend-shutdown.ts`, `electron/src/backend-manager.ts`, `process-stopper.ts`, `claude-driver.ts`, `sdk-session-manager.ts`) | Confirmed | Coordinate shutdown deadlines so subprocess lookup (`2.5s`) < Claude tree stop (`3.5s`) < manager managed stop (`4.5s`) < Electron graceful shutdown (`10s`), leaving room for initial stop plus retained startup teardown retry before Electron force-kills the backend. |
| 2 | P2 | Retry descendant verification after Claude exits (`process-stopper.ts`, `claude-driver.ts`) | Confirmed | Retain captured `{ pid, startedMs }` descendants per `(pid, registeredAt)` inside `createProcessStopper` until confirmed gone so retries after the parent exits re-verify/stop captured descendants and return `{ status: "stopped" }` once all are gone; in `ClaudeSdkDriver.stopRecordedProcessTree`, invoke `stopProcessTree` on retry after `childExited` when `treeStopFailedError !== null` while still rejecting `"gone"`/`"reused"` overrides. |
| 3 | P2 | Publish the exit after a force-stop retry succeeds (`claude-driver.ts`) | Confirmed | Record `deferredExit` when `consumeLoop` finishes before tree teardown is confirmed, and publish `notifyExit(exitCode, error)` once teardown confirmation arrives (on force-stop retry or late completion when not `closing`). |
| 4 | P2 | Clear stale effort settings from resumed Claude snapshots (`claude-driver.ts`, `sdk-session-manager.ts`) | Confirmed | Emit explicit `effort: ""` on resumed startup `session.config` when saved launch options omit an effort override, and clear `merged.effort` in `SdkSessionManager` when `event.config.effort === ""` (matching `model: ""`). |

## Round 14 (`impl-2-review-14.md`)

Reviewer: `gpt-6.2-sol` (Codex Mode A, `impl-2-review-14.md`).

| # | Severity | Finding | Verdict | Action |
|---|---|---|---|---|
| 1 | P1 | Preserve Claude's built-in default account configuration (`claude-driver.ts`) | Confirmed | Remove the unconditional `env.CLAUDE_CONFIG_DIR = ctx.accountHomeDir` override in `buildClaudeEnv`: `session-lifecycle.ts` already passes `CLAUDE_CONFIG_DIR` inside `ctx.env` via `accountSpawnEnv` only when a non-default account override is active, leaving default-account sessions to use `~/.claude.json` (or any inherited `CLAUDE_CONFIG_DIR`). |
| 2 | P2 | Wait for live Claude process trees before backend exit (`sdk-session-manager.ts`, `session-lifecycle.ts`) | Confirmed | Retry retained live sessions in `SdkSessionManager.stopAllSessions(budgetMs)` within the remaining shutdown budget (and run live teardown + retained startup teardowns concurrently under an 8.5s budget in `prepareForShutdown()`), so a slow live Claude stop (>3.5s) finishes before backend exit within Electron's 10s deadline. |
| 3 | P2 | Verify POSIX descendant identities before retrying a stop (`process-stopper.ts`) | Confirmed | Record POSIX descendant start times (`ops.startTime(pid)`) when capturing the tree (when `row.startedMs` is absent), and verify each retained descendant's start time on retry after parent exit before signaling so a reused PID is never signaled. |
| 4 | P2 | Settle background Agent calls on their final notification (`claude-driver.ts`) | Confirmed | Keep `tool_call` items in `"running"` status when `tool_use_result` reports `status: "async_launched"` / `"remote_launched"` / `isAsync: true`, register `agentId`/`taskId`/`backgroundTaskId -> toolUseId`, and settle the `tool_call` item (plus any owned `backgroundEndsWithFinalResponse` commands) on `system/task_notification` with terminal status, `output_file` log, and summary. |

## Round 15 (`impl-2-review-15.md`)

Reviewer: `gpt-6.2-sol` (Codex Mode A, `impl-2-review-15.md`).

| # | Severity | Finding | Verdict | Action |
|---|---|---|---|---|
| 1 | P2 | Keep captured descendants when retrying a process-tree stop (`process-stopper.ts`) | Confirmed | When retrying a stop while the parent PID is still alive, merge any previously retained `capturedTrees` entries not present in the fresh snapshot (verified via `runningCaptured(..., true)`) before updating `capturedTrees` and signaling, so grandchildren reparented after an intermediate shell exited are never lost. |
| 2 | P2 | Cap teardown retries by the remaining shutdown budget (`sdk-session-manager.ts`, `session-lifecycle.ts`) | Confirmed | Race each iteration of `SdkSessionManager.stopAllSessions(budgetMs)` and `prepareForShutdown()`'s retained-startup retry loop against the remaining budget (`deadline - Date.now()`) so teardown never overshoots the shutdown budget before `sessionQueue.drain()`. |
| 3 | P2 | Stream the first reply on Claude CLIs without prompt UUIDs (`claude-driver.ts`) | Confirmed | Detect modern UUID-capable CLIs from `initializationResult()` (`claude_code_version` / `hook_on_failure_supported` / `capabilities`); only defer unstamped frames into `AMBIGUOUS_TURN_ID` when the producer is known/hinted to support prompt UUIDs (or for slash commands / sessions with active background work), so legacy CLIs without prompt UUIDs stream first-turn text and thinking deltas live before `result`, with a re-attribution fallback if a minimal stub still delivers a background `result`. |

## Round 16 (`impl-2-review-16.md`)

Reviewer: `gpt-6.2-sol` (Codex Mode A, `impl-2-review-16.md`).

| # | Severity | Finding | Verdict | Action |
|---|---|---|---|---|
| 1 | P2 | Include descendants spawned during POSIX process discovery (`process-stopper.ts`) | Confirmed | Capture POSIX `lstart` in the single `ps -A -o pid=,ppid=,stat=,lstart=` snapshot (`ProcessRow.startedSec`) to eliminate per-descendant pre-signal `ps` lookups, AND discover/signal any newly spawned descendants of captured live PIDs during teardown verification before reporting `{ status: "stopped" }`. |
| 2 | P2 | Stream the first resumed reply on Claude CLIs without prompt UUIDs (`claude-driver.ts`) | Confirmed | Initialize `hasPendingBackgroundWork = false` (instead of `Boolean(ctx.resumeNativeSessionId)`) so resumed sessions on legacy CLIs without prompt UUIDs stream first-turn text and thinking deltas live before `result` while modern resumed CLIs still use `initHintsModernCli`. |
| 3 | P3 | Preserve Bash exit codes from the original tool result (`claude-driver.ts`) | Confirmed | In `extractBashResult`, check the original `textOutput` for `/exit code\s+(-?\d+)/i` before falling back to structured `output` when `isError && exitCode === 1`, preserving codes like `127` alongside structured stderr display. |

## Round 17 (`impl-2-review-17.md`)

Reviewer: `gpt-6.2-sol` (Codex Mode A, `impl-2-review-17.md`).

| # | Severity | Finding | Verdict | Action |
|---|---|---|---|---|
| 1 | P1 | Expand the stop tree only from verified process identities (`process-stopper.ts`) | Confirmed | In `runningCaptured`, never seed `collectTree` from a PID that exists in the current snapshot with a mismatched start time (reused PID), remove reused PIDs from `allKnownPids`, and skip pre-parent children when expanding so an unrelated replacement process's children are never signaled. |
| 2 | P2 | Keep newly found descendants in subsequent stop polls (`process-stopper.ts`) | Confirmed | Append newly discovered descendants into the tracked `entries` array inside `waitForCapturedExit` so subsequent polls and SIGKILL escalation keep tracking them until they exit. |

## Round 18 (`impl-2-review-18.md`)

Reviewer: `gpt-6.2-sol` (Codex Mode A, `impl-2-review-18.md`).

| # | Severity | Finding | Verdict | Action |
|---|---|---|---|---|
| 1 | P1 | Preserve Windows process identities after the parent exits (`process-stopper.ts`) | Confirmed | Pass captured `startedMs` (`knownStartedMs`) into `collectTree` when expanding exited PIDs so Windows stale-ppid age checks (`child.startedMs < parentStarted`) still reject pre-parent processes even after the parent disappears from the snapshot. |
| 2 | P2 | Retain newly discovered descendants before the next poll (`process-stopper.ts`) | Confirmed | Call `syncRetained(left)` inside `waitForCapturedExit` on every poll where new descendants are discovered so a subsequent poll failure never loses newly discovered identities across retries. |
| 3 | P2 | Attach background approvals to the turn that launched the tool (`claude-driver.ts`) | Confirmed | In `canUseTool`, check `toolItemsById.get(callbackOptions.toolUseID)?.turnId` first so approvals for background subagent tools attach to their originating turn even when a newer foreground turn is active. |
| 4 | P2 | Clear unconfirmed model and permission settings on resume (`claude-driver.ts`, `sdk-session-manager.ts`) | Confirmed | On resumed startup, emit explicit `""` for any unconfirmed `model`, `effort`, or `permissionMode` fields in `initialConfigEvent`, and delete `merged.permissionMode` in `SdkSessionManager` when `event.config.permissionMode === ""`. |

## Round 19 (`impl-2-review-19.md`)

Reviewer: `gpt-6.2-sol` (Codex Mode A, `impl-2-review-19.md`).

| # | Severity | Finding | Verdict | Action |
|---|---|---|---|---|
| 1 | P1 | Verify POSIX process identities before expanding the stop tree (`process-stopper.ts`) | Confirmed | Compare captured POSIX `startedSec` against the current snapshot (`row.startedSec` or `ops.startTime(entry.pid)`) on EVERY poll (including the first stop pass, not only retries), marking mismatched PIDs as reused so neither the replacement process nor its children are ever signaled. |
| 2 | P2 | Check whether Claude kept the prompt queued after Interrupt (`claude-driver.ts`) | Confirmed | Inspect the `SDKControlInterruptResponse` returned by `queryRuntime.interrupt()`; when `still_queued` includes `activePromptUuid`, reject `interrupt()` with an actionable error so the UI knows the prompt remains queued and offers Force Stop. |
| 3 | P2 | Finish signaling SDK descendants before restarting the backend (`process-stopper.ts`, `claude-driver.ts`, `sdk-session-manager.ts`, `types.ts`) | Confirmed | Separate the termination-signaling step from the exit-verification deadline via `StopCallOptions` (`onSignalStart` / `onSignaled`) and `SdkDriverHandle.waitForPendingSignals`: if the shutdown/stop deadline expires while `ops.signal` is actively signaling a captured tree, finish signaling every captured descendant before returning to exit/restart. |

## Round 20 (`impl-2-review-20.md`)

| # | Priority | Finding | Decision | Rationale / Fix |
|---|---|---|---|---|
| 1 | P2 | Do not infer prompt UUID support from result counters (`claude-driver.ts:2603-2612`) | Confirmed | Only set `producerEchoesPromptUuid = true` when `resultUuids.length > 0`; do not infer UUID echoing from `queued_turn_count` or `result_index`. Keep `queued_turn_count > 0` checked separately so unstamped replies with `queued_turn_count: 0` or `result_index` still settle the active turn and dispatch the next queued prompt. |
| 2 | P2 | Give Claude teardown retries a way to recover (`claude-driver.ts:1540-1544`, `process-stopper.ts`) | Confirmed | Track `treeCaptured` via `StopCallOptions.onTreeCaptured` (and `onSignalStart` / post-capture `{ status: "failed" }` outcomes) to distinguish pre-capture lookup failures from failures verifying a captured process tree. If a pre-capture failure occurs and Claude exits before retry (`gone`/`reused` with no captured tree), log a warning and recover instead of failing indefinitely. |
| 3 | P2 | Expose when bypass permissions requires a relaunch (`claude-driver.ts:1957-1960`) | Confirmed | Expose `options.availablePermissionModes` and `options.relaunchRequiredPermissionModes` in `session.config` (with `"bypassPermissions"` listed under `relaunchRequiredPermissionModes` unless the session launched with `bypassPermissions` enabled), and reject live `setConfig({ permissionMode: "bypassPermissions" })` with an actionable relaunch-required error when bypass was not enabled at launch. |

## Round 21 (`impl-2-review-21.md`)

| # | Priority | Finding | Decision | Rationale / Fix |
|---|---|---|---|---|
| 1 | P2 | Finish signaling SDK processes before backend exit (`sdk-session-manager.ts:2433-2436`, `claude-driver.ts`, `session-lifecycle.ts`) | Confirmed | Track a pre-signal discovery barrier alongside the active-signal barrier in `ClaudeSdkDriver` and `SdkSessionManager` fallback teardown: when `stopAllSessions(budgetMs)` or `retryRetainedStartups()` hits its exit-verification budget while process discovery is still in flight, `waitForPendingSignals()` waits (bounded by `stopTimeoutMs`) for discovery to enter signaling and then awaits signaling completion for all captured descendants before returning, applying the remaining shutdown budget strictly to exit verification. Also guarantee at least one teardown/signaling pass when remaining shutdown budget is `0`. |

## Round 22 (`impl-2-review-22.md`)

| # | Priority | Finding | Decision | Rationale / Fix |
|---|---|---|---|---|
| 1 | P2 | Finish SIGKILL escalation before shutdown returns (`process-stopper.ts`, `claude-driver.ts`, `sdk-session-manager.ts`) | Confirmed | Add `StopCallOptions.escalateSignal` and `force` argument on `onSignalStart`/`onSignaled` (plus `ProcessOps.singlePhaseForce` for Windows `taskkill /F`). When `stopAllSessions()` times out during POSIX `SIGTERM` grace, `waitForPendingSignals()` aborts `escalateSignal` to wake `waitForCapturedExit` immediately, trigger `SIGKILL` escalation for surviving descendants, and await completion of the `SIGKILL` pass before shutdown returns. |
| 2 | P2 | Block data-folder changes while startup teardown is unresolved (`session-lifecycle.ts`, `index.ts`) | Confirmed | Expose `unresolvedStartupTeardownCount()` on `session-lifecycle.ts` (returning `failedStartupTeardowns.size`) and include it in `index.ts` `findBusyReason()` so data-folder moves/switches are rejected while any unpublished SDK startup teardown remains unresolved. |

## Round 23 (`impl-2-review-23.md`)

| # | Priority | Finding | Decision | Rationale / Fix |
|---|---|---|---|---|
| 1 | P2 | Wait for SIGKILL escalation on POSIX shutdown (`process-stopper.ts:145-146`) | Confirmed | Remove the accidental `singlePhaseForce: true` from `createPosixProcessOps()` (only `createWindowsProcessOps()` sends `taskkill /F` on the first pass) and assert `singlePhaseForce` on both POSIX and Windows adapters in `process-stopper.test.ts`. |

## Round 24 (`impl-2-review-24.md`)

| # | Priority | Finding | Decision | Rationale / Fix |
|---|---|---|---|---|
| 1 | P1 | Keep the SDK stream open until process-tree capture completes (`claude-driver.ts:3069-3071`) | Confirmed | Replace `if (closing) break;` with `if (closing) continue;` in `consumeLoop` so incoming frames during teardown are ignored without calling `queryRuntime.return()` and closing the SDK transport/stdin prematurely before `stopRecordedProcessTree()` finishes capturing and stopping descendants. |
| 2 | P2 | Reflect Claude conversation resets in the Taskflow transcript (`claude-driver.ts:2865-2876`) | Confirmed | Handle `msg.type === "conversation_reset"` in `handleSdkMessage`: update `nativeSessionId` to `msg.new_conversation_id` via `onNativeSessionId` (before inspecting `msg.session_id`), and emit a visible transcript boundary separator item (`Conversation cleared. Claude started a fresh context.` / trigger-specific label) attached to the active turn (or as a self-contained completed boundary turn when idle). |

## Round 25 (`impl-2-review-25.md`)

| # | Priority | Finding | Decision | Rationale / Fix |
|---|---|---|---|---|
| 1 | P2 | Force-stop descendants discovered during exit verification (`process-stopper.ts:526-538`) | Confirmed | Loop the `SIGKILL` phase (bounded by `MAX_KILL_ESCALATION_PASSES`) and wake `waitForCapturedExit` early whenever a previously-unsignaled descendant is discovered, sending `SIGKILL` to newly verified descendants before returning `failed`. |
| 2 | P2 | Settle background commands when their actual caller finishes (`claude-driver.ts:2785-2790`) | Confirmed | In `handleResultMessage()`, settle and delete only `"__turn__"`-owned `backgroundEndsWithFinalResponse` entries, leaving subagent-owned entries pending until their owning `tool_result` or `task_notification` arrives. |
| 3 | P2 | Preserve Claude errors after a failed interrupt request (`claude-driver.ts:3425-3427`, `2807-2815`) | Confirmed | Clear `interruptedTurnId` if `queryRuntime.interrupt()` rejects, times out, or leaves the prompt `still_queued`; in `handleResultMessage()`, let an explicit non-abort `terminal_reason` (e.g. `api_error`) take precedence over `interruptedTurnId`. |

## Round 26 (`impl-2-review-26.md`)

| # | Priority | Finding | Decision | Rationale / Fix |
|---|---|---|---|---|
| 1 | P2 | Settle interrupted tool items before persisting shutdown history (`claude-driver.ts:3538-3543`) | Confirmed | Add `settleUnfinishedItemsAndTurn()` called after confirmed process-tree teardown in `close()`, `interrupt({ force: true })`, and `consumeLoop` exit/error: marks any still-`running` tool items (`command_execution`, `tool_call`, `file_change`, `file_read`, `file_search`) as `failed` with an interruption note and settles the active turn before `.sdk.jsonl` drains. |
| 2 | P2 | Recheck retained startup cleanup before blocking data-folder changes (`session-lifecycle.ts`, `index.ts:492-496`) | Confirmed | Add `recheckUnresolvedStartupTeardowns()` on `session-lifecycle.ts` (retrying `assertNoFailedStartupTeardown` for retained entries and returning the remaining count) and await it in `index.ts` `findBusyReason()` so recovered failures unblock data-folder changes while genuinely live processes continue to block. |

## Round 27 (`impl-2-review-27.md`)

| # | Priority | Finding | Decision | Rationale / Fix |
|---|---|---|---|---|
| 1 | P2 | Settle foreground tool items when a turn is interrupted (`claude-driver.ts:2849-2855`) | Confirmed | Track `toolParentById` and `backgroundToolUseIds` (for `backgroundTaskId` Bash and `async_launched` Agents); when `handleResultMessage()` ends a turn as `interrupted` or `failed`, settle unfinished non-background tool items belonging to that `turnId` as `failed` with an interruption note while leaving background tasks untouched. |
| 2 | P2 | Preserve final transcript events across shutdown retries (`sdk-session-manager.ts:2389-2395`) | Confirmed | Split `LiveSdkSession.ingestionClosed` from `session.closed`: keep `session.closed = true` rejecting client mutations after a failed teardown attempt, while deferring `session.ingestionClosed = true` and `session.coalescer.dispose()` until teardown succeeds so a retry of `stopSession()` still ingests and persists final settled tool/turn updates. |
| 3 | P2 | Retry startup cleanup before counting active sessions (`index.ts:492-493`) | Confirmed | Run `await sessionLifecycle.recheckUnresolvedStartupTeardowns()` before counting `ptyManager.list().length + sdkSessionManager.activeSessionCount()` in `findBusyReason()` so a recovered publication rollback clears its retained `liveSessions` entry before the active-session check runs. |

## Round 28 (`impl-2-review-28.md`)

| # | Priority | Finding | Decision | Rationale / Fix |
|---|---|---|---|---|
| 1 | P2 | Wait for follow-up SIGKILL passes during shutdown (`process-stopper.ts`, `claude-driver.ts`) | Confirmed | Keep the force-signal barrier (`onSignalStart(true)` .. `onSignaled(true)`) open across the post-`SIGKILL` descendant discovery scan and any follow-up `SIGKILL` passes until a scan confirms no newly discovered unsignaled descendants remain (while still skipping remaining `killGraceMs` exit-verification sleep once `escalateSignal` is aborted). |

## Round 29 (`impl-2-review-29.md`)

| # | Priority | Finding | Decision | Rationale / Fix |
|---|---|---|---|---|
| 1 | P2 | Keep background streams open when the foreground turn ends (`claude-driver.ts:2772-2773`) | Confirmed | Track `scopeKey` on `streamedTextByMessageId` entries; in `handleResultMessage()`, finalize and clear only `"root"` and non-background scopes (`!isBackgroundTool(scopeKey)`), leaving active background subagent streaming blocks and reconciliation records intact across foreground turn completion so their final replies reconcile cleanly without duplicates. |
| 2 | P3 | Preserve the SDK's total for truncated Glob results (`claude-driver.ts:603-606`) | Confirmed | In `extractSearchResult()`, prefer `structured.totalMatches` (then `numMatches`, `totalFiles`, `numFiles`, `filenames.length`) so truncated Glob results preserve the true match total instead of the truncated `numFiles` count. |

## Round 30 (`impl-2-review-30.md`)

| # | Priority | Finding | Decision | Rationale / Fix |
|---|---|---|---|---|
| 1 | P2 | Keep tracking Claude descendants after POSIX reparenting (`process-stopper.ts:585-587`, `claude-driver.ts`) | Confirmed | Spawn Claude Code on POSIX with `detached: true` so it runs in its own isolated process group (`pgid === childPid`), capture `pgid` in `ps -A -o pid=,ppid=,pgid=,stat=,lstart=`, pass `isolatedProcessGroup: process.platform !== "win32"` in `StopCallOptions`, and track isolated group PGIDs (with start-time and backend-PGID guards) across polls/retries so reparented descendants (`ppid === 1`, `pgid === rootPid`) are still discovered and killed. |
| 2 | P2 | Coordinate Electron's quit deadline with SDK termination (`electron/src/backend-shutdown.ts:24-25`, `settings-routes.ts`, `session-lifecycle.ts`, `sdk-session-manager.ts`, `claude-driver.ts`) | Confirmed | Expose active shutdown signaling state (`signaling: boolean`) from `POST /api/system/shutdown` (backed by `sessionLifecycle.isShutdownSignaling()` -> `sdkSessionManager.hasPendingSignals()` + driver `hasPendingSignals()`), shorten backend's exit-verification budget in `prepareForShutdown()` to `5_000` ms, and have Electron's `stopBackendProcessGracefully()` probe `POST /api/system/shutdown` when `timeoutMs` expires and extend the wait (bounded by `maxSignalingExtensionMs`) while the backend reports `{ signaling: true }`. |
| 3 | P2 | Reject new prompts while Force Stop is in progress (`claude-driver.ts:3472-3475`) | Confirmed | Add a `forceStopping` fence set before `stopRecordedProcessTree()` in `interrupt({ force: true })` and cleared if teardown fails; reject `sendPrompt()` and `setConfig()` while `forceStopping` is true. |

## Round 31 (`impl-2-review-31.md`)

| # | Priority | Finding | Decision | Rationale / Fix |
|---|---|---|---|---|
| 1 | P1 | Do not signal a replacement POSIX process group (`process-stopper.ts:750-756`) | Confirmed | Only run the uncaptured orphan-group scan when `started === null` (PID is not running) AND `!rows.some((r) => r.pid === pid)`; when `started > registeredSec`, PID was reused so return `{ status: "reused" }` (or stop only previously captured retained descendants without scanning the reused PGID). |
| 2 | P2 | Verify descendant teardown after Claude exits (`claude-driver.ts:1721-1723`) | Confirmed | Remove the `childExited` early-return shortcut in `stopRecordedProcessTree()` and invoke `stopRecordedProcessTree()` inside `waitForConfirmedTreeTeardown()` on natural/crash exit when `childPid > 0 && !treeStopConfirmed` so orphaned descendants in Claude's isolated group are always verified and stopped before reporting exit or close success. |
| 3 | P2 | Check the isolated group when the leader exits during discovery (`process-stopper.ts:811-818`) | Confirmed | When `ops.startTime(pid)` verifies `started <= registeredSec` and `rootRow` is absent in `ops.processes()`, still track `pid` in `trackedPgids` (guarded against reuse if `rootRow` is present with a mismatched `startedSec`) and stop any discovered orphans in that group. |
| 4 | P2 | Report startup teardown signaling to Electron (`types.ts`, `claude-driver.ts`, `sdk-session-manager.ts`, `session-lifecycle.ts`) | Confirmed | Expose `hasPendingSignals?(): boolean` on `SdkSessionDriver` (tracked in `ClaudeSdkDriver` across all active stop ops including aborted `start()` teardowns) and check registered drivers in `SdkSessionManager.hasPendingSignals()` so `POST /api/system/shutdown` reports `signaling: true` during in-flight startup teardown. |

## Round 32 (`impl-2-review-32.md`)

| # | Priority | Finding | Decision | Rationale / Fix |
|---|---|---|---|---|
| 1 | P2 | Stop Windows descendants when the parent exits during discovery (`process-stopper.ts:831`) | Confirmed | Walk `collectTree(rows, pid, rootRow ? undefined : new Map([[pid, started * 1000]]))` even when `rootRow` is absent, filtering out the exited `pid`, so surviving Windows children whose `ppid === pid` (with `startedMs >= started * 1000`) are still captured and killed while stale pre-parent links are excluded. |
| 2 | P2 | Keep prompt submission blocked while a timed-out force stop runs (`claude-driver.ts:3520-3524`) | Confirmed | Guard `sendPrompt()` and `setConfig()` on `closed || forceStopping || pendingStopOps.size > 0 || treeStopConfirmed` so mutations stay blocked while a timed-out underlying stop op is still in flight (or after it kills Claude), reopening only when teardown has settled as failed. |
| 3 | P3 | Preserve the full match count for truncated Grep results (`claude-driver.ts:595-599`) | Confirmed | Prefer `structured.totalLines` over `structured.numLines` (`totalMatches ?? numMatches ?? totalLines ?? numLines ?? matches.length`) when normalizing Grep content-mode results. |

## Round 33 (`impl-2-review-33.md`)

| # | Priority | Finding | Decision | Rationale / Fix |
|---|---|---|---|---|
| 1 | P1 | Stop tracking POSIX groups whose leader PID was reused (`process-stopper.ts:426-432`) | Confirmed | Delete any reused PID from `trackedPgids`, and before expanding `trackedPgids` in `runningCaptured()` drop any `pgid` whose leader PID is in `reusedPids` or currently held by a live process not in `alivePids`. |
| 2 | P2 | Verify Windows descendants after Claude has already exited (`process-stopper.ts`, `claude-driver.ts:1706-1709`) | Confirmed | Add `StopCallOptions.scanOrphansOnExit` (enabled by `ClaudeSdkDriver`): when `started === null` on Windows (`ops.singlePhaseForce`) and no live replacement holds `pid`, scan `ops.processes()` for surviving children with `ppid === pid` and `startedMs >= registeredAt - 1000` (excluding stale pre-parent links) and stop them. |
| 3 | P2 | Revoke the agent token when Claude exits (`types.ts`, `claude-driver.ts:3367-3371`, `sdk-session-manager.ts`, `session-lifecycle.ts`) | Confirmed | Add `SdkDriverCallbacks.onProcessExit?()`, fire it idempotently from `ClaudeSdkDriver` as soon as the child process/stream exits (before awaiting tree teardown), and wire it to `SdkSessionManager.revokeSessionToken(sessionId, generation)` so the scoped `sdk-agent` token is revoked immediately even when teardown fails and defers `onExit`. |

## Round 34 (`impl-2-review-34.md`)

| # | Priority | Finding | Decision | Rationale / Fix |
|---|---|---|---|---|
| 1 | P1 | Block SDK publication as soon as the Claude process exits (`session-lifecycle.ts:1171-1173`) | Confirmed | Set `if (!launch.published) launch.exitedBeforePublish = true;` synchronously inside `onProcessExit()` (alongside revoking the agent token) so pre-publication exits always fail/roll back publication even when `onExit()` is delayed by descendant teardown, preserving resumed `.sdk.jsonl` transcripts. |
| 2 | P1 | Verify retained POSIX group identities before signaling (`process-stopper.ts:896-903`) | Confirmed | Before expanding cached `trackedPgids` on retry while the root is still alive, verify every live leader row matching a cached `pgid` against its recorded `minStartSec` and delete any reused leader's PGID (and remove empty maps from `capturedPgids`). |
| 3 | P2 | Scan for uncaptured Windows children on teardown retry (`process-stopper.ts:765-769`) | Confirmed | Extract `discoverWindowsOrphans(pid, minStartMs)` and also merge verified Windows orphan children (using the retained root's `startedMs` when available) into `descendants` inside the `retained` retry branch when `started === null && callOptions?.scanOrphansOnExit && ops.singlePhaseForce`. |

## Round 35 (`impl-2-review-35.md`)

| # | Priority | Finding | Decision | Rationale / Fix |
|---|---|---|---|---|
| 1 | P2 | Track late Windows descendants during teardown retries (`process-stopper.ts:433-437`) | Confirmed | In `runningCaptured()`, also seed `exitedPids` that carry a captured Windows `startedMs` (`knownStartedMs.has(pid)`) during retries (`verifyPosixIdentity === true`) so `collectTree(safeRows, seed, knownStartedMs)` still follows `ppid` links to late-spawned Windows grandchildren while excluding stale pre-parent links and reused PIDs. |

## Round 36 (`impl-2-review-36.md`)

| # | Priority | Finding | Decision | Rationale / Fix |
|---|---|---|---|---|
| 1 | P1 | Remember reused Windows PIDs across teardown retries (`process-stopper.ts:392-400`) | Confirmed | Track `capturedReusedPids` per key alongside `capturedTrees`, remove any detected reused PID from `capturedTrees` and `tracked` immediately, and exclude `knownReusedPids` on all subsequent polls/retries and `discoverWindowsOrphans()` so if the replacement process later exits its children are never expanded or signaled. |
| 2 | P2 | Wait for the fake SDK driver before testing teardown (`session-sdk.test.ts:2565-2568`) | Confirmed | Replace fixed `await Bun.sleep(15)` calls in cases #11, #12, #13, and #15 of `session-sdk.test.ts` with deterministic promises resolved inside `driver.start()` right after installing `ctx.signal?.addEventListener("abort", ...)`. |


## Round 37 (`impl-2-review-37.md`)

| # | Severity | Finding | Decision | Action |
|---|---|---|---|---|
| 1 | P2 | Track Windows descendants after their launcher exits (`process-stopper.ts:1020-1022`) | Deferred (platform / scope) | `process-stopper.ts` is Taskflow's shared one-shot `Win32_Process` snapshot stopper (spec §3 line 147 specifies recording child PID + start time and tearing down via `process-stopper.ts`). On POSIX we added `detached: true` + `pgid` tracking (zero-dependency OS primitive). On Windows, tracking descendants whose intermediate launcher already exited before stop time requires Win32 Job Objects (`CreateJobObjectW` / `AssignProcessToJobObject` / `TerminateJobObject`) via native FFI or a Windows helper binary, which is out of scope for Section 2 and cannot be safely tested on macOS without a Windows runner. Documented as a Windows follow-up note in `handoff.md`. |
| 2 | P2 | Preserve successful turns when Force Stop fails (`claude-driver.ts:3530-3535`) | Confirmed | Only mark `forceInterrupted = true` when `onSignalStart` fires during an active `forceStopping` attempt (or once `stopRecordedProcessTree()` succeeds), and never let `forceInterrupted` override a clean `subtype === "success" && !msg.is_error` result in `handleResultMessage()`. Add regression test reproducing a delayed process-discovery timeout while Claude completes a turn cleanly. |


## Round 38 (`impl-2-review-38.md`)

| # | Severity | Finding | Decision | Action |
|---|---|---|---|---|
| 1 | P2 | Track Windows workers after their launcher exits (`process-stopper.ts:1020-1022`) | Deferred (same as R37 #1) | Already triaged in Round 37: requires native Win32 Job Objects outside Section 2's snapshot-based `process-stopper.ts` scope; documented in `handoff.md`. |
| 2 | P2 | Wait for process discovery before exiting the backend (`claude-driver.ts:1570-1576`) | Confirmed | Bound `pendingDiscoveryBarriers` in `waitForPendingSignals()` by `discoveryWaitTimeoutMs` (default `stopTimeoutMs * 2`, i.e. `7_000` ms > two sequential `2_500` ms Windows lookups) so discovery finishes and hands off to `onSignalStart` -> `pendingSignalBarriers` before shutdown returns. Add regression test with two sequential lookups exceeding `stopTimeoutMs`. |
| 3 | P2 | Confirm an interrupt failed before recommending Force Stop (`claude-driver.ts:3593-3598`) | Confirmed | Per `sdk.d.ts` `SDKControlInterruptResponse.still_queued`, an interrupt during the first-command prewait window is latched and emits an aborted result even though `still_queued` lists the prompt UUID. Check already-settled `"interrupted"` status and provisionally wait up to `stillQueuedConfirmMs` on the first turn before clearing `interruptedTurnId` and recommending Force Stop. Add regression test. |


## Round 39 (`impl-2-review-39.md`)

| # | Severity | Finding | Decision | Action |
|---|---|---|---|---|
| 1 | P2 | Track Windows descendants after their launcher exits (`process-stopper.ts:1020-1022`) | Deferred (same as R37 #1 / R38 #1) | Already triaged: requires native Win32 Job Objects outside Section 2's snapshot-based `process-stopper.ts` scope; documented in `handoff.md`. |
| 2 | P2 | Wait for the graceful deadline before recommending Force Stop (`claude-driver.ts:3666-3671`) | Confirmed | Default `stillQueuedConfirmMs` to `this.interruptTimeoutMs` (full remaining 10-second graceful interrupt deadline per spec §3 line 148) instead of capping at 750 ms. Update test to verify confirmation across the remaining graceful deadline. |
