# Section 3 implementation review triage (`impl-3-review.md`)

Reviewer: `gpt-6.2-sol` (Codex Mode A, `impl-3-review.md`).

| # | Severity | Finding | Verdict | Action |
|---|---|---|---|---|
| 1 | P1 | Catch failed writes of server-request rejections (`codex-driver.ts`, `jsonrpc-stdio.ts`) | Confirmed | Attach `.catch(() => undefined)` to every fire-and-forget `responder.reject(...)` call in both `JsonRpcStdioClient` and `CodexAppServerDriver` so broken-pipe errors never surface as unhandled rejections. |
| 2 | P1 | Show the actual scope of a permission grant (`codex-driver.ts`) | Confirmed | Format concrete `fileSystem` (`read`, `write`, `entries`, `globScanMaxDepth`) and `network` (`enabled`) scopes via `formatPermissionGrantScope` independently of `reason`, stop placing `cwd` in `filePath`, and restrict `options` to `["deny"]` if any requested permission cannot be displayed. |
| 3 | P1 | Preserve streamed content when closing a session (`codex-driver.ts`) | Confirmed | Accumulate `agentMessage`, `commandExecution`, `reasoning`, and `plan` deltas directly into `activeItemsById` so `settleUnfinishedItemsAndTurn` preserves complete partial transcripts on close/interrupt/crash. |
| 4 | P1 | Preserve configured workspace sandbox restrictions (`codex-driver.ts`) | Confirmed | Capture the effective `SandboxPolicy` returned by `thread/start` / `thread/resume` and preserve its `writableRoots`, `networkAccess`, `excludeSlashTmp`, and `excludeTmpdirEnvVar` fields on `turn/start` unless overridden via `setConfig` (restoring saved policy when switching back). |
| 5 | P2 | Start teardown even when stdin is backpressured (`jsonrpc-stdio.ts`) | Confirmed | Bound `endStdinSafe` with a timeout and abort signal, and let `close({ force: true })` preempt an in-flight graceful close's stdin drain / grace wait to invoke `stopProcessTree` immediately. |
| 6 | P2 | Reset live model and effort in Codex, not just in Taskflow (`codex-driver.ts`) | Confirmed | Capture thread default `model` and `reasoningEffort` from `thread/start` / `thread/resume`; restore and explicitly send them on next `turn/start` when clearing via `setConfig`, or reject clearing after a prior turn override if no thread default is known. |
| 7 | P2 | Drain queued prompts after a turn-start error (`codex-driver.ts`) | Confirmed | Replace single-shift dispatch with a guarded `drainPendingPrompts` FIFO loop so a failed queued `turn/start` emits an error item and continues draining subsequent queued prompts without letting new prompts jump ahead. |
| 8 | P2 | Keep thread token totals after turn completion (`codex-driver.ts`) | Confirmed | Track `latestTotalUsage` from `thread/tokenUsage/updated` and re-emit cumulative `session.usage` immediately after `turn.completed` so `SdkSessionManager` keeps session totals separate from per-turn `last` usage. |
| 9 | P2 | Pass current project instructions when resuming Codex (`codex-driver.ts`) | Confirmed | Pass `developerInstructions: ctx.systemPrompt` on `thread/resume` alongside `thread/start`. |
| 10 | P2 | Exclude unused native turn history from resume responses (`codex-driver.ts`) | Confirmed | Pass `excludeTurns: true` on `thread/resume` so long threads do not bloat or overflow the 64 MiB line limit with unused turn history. |

## Round 2 (`impl-3-review-2.md`)

Reviewer: `gpt-6.2-sol` (Codex Mode A, `impl-3-review-2.md`).

| # | Severity | Finding | Verdict | Action |
|---|---|---|---|---|
| 1 | P1 | Show the full scope of Codex command approvals (`codex-driver.ts`) | Confirmed | Render `cwd`, `networkApprovalContext` (`protocol://host`), and `additionalPermissions` (via `formatPermissionGrantScope`) independently of `reason`; handle `humanCommand` (omitting `allow_session`) and `writeStdin`; restrict `options` to `["deny"]` if command/network/permission scope cannot be displayed. |
| 2 | P1 | Keep secret Codex answers out of session events (`codex-driver.ts`, `packages/shared/src/types/sdk.ts`) | Confirmed | Preserve `isSecret?: boolean` on `SdkUserInputQuestion`, track `secretQuestionIds` on pending user-input requests, send full answers to Codex, and omit secret question answers from `request.resolved` events so secrets never enter `.sdk.jsonl` or WebSocket broadcasts. |
| 3 | P2 | Allow unused Codex sessions to resume after restart (`codex-driver.ts`, `types.ts`, `session-lifecycle.ts`) | Confirmed | Pass `resumeHasPriorTurns` derived from `.sdk.jsonl` on `SdkDriverStartContext`; when `resumeHasPriorTurns === false` and `thread/resume` reports a missing rollout, recover via `thread/start` and report the new native ID (while still failing if prior turns existed). |
| 4 | P2 | Account for in-flight overrides when resetting Codex effort (`codex-driver.ts`) | Confirmed | Snapshot `sentModel`/`sentEffort` before sending `turn/start`, track `inFlightModelOverrides`/`inFlightEffortOverrides`, and guard resets against both sent and in-flight overrides. |
| 5 | P2 | Honor interrupts while a Codex turn is starting (`codex-driver.ts`) | Confirmed | Register `turnStartWaiters` during `dispatchingTurn` so `interrupt()` waits up to the remaining `interruptTimeoutMs` deadline for the new `turnId` and sends `turn/interrupt`, or throws a timeout error if the turn never starts within the deadline. |

## Round 3 (`impl-3-review-3.md`)

Reviewer: `gpt-6.2-sol` (Codex Mode A, `impl-3-review-3.md`).

| # | Severity | Finding | Verdict | Action |
|---|---|---|---|---|
| 1 | P1 | Show which files a patch approval covers (`codex-driver.ts`) | Confirmed | Track affected file paths/operations per `fileChange` `itemId` in `fileChangesByItemId`, display `grantRoot` and affected files in `item/fileChange/requestApproval`, and restrict `options` to `["deny"]` if neither affected files nor `grantRoot` can be displayed. |
| 2 | P1 | Preserve workspace sandbox restrictions on the first mode switch (`codex-driver.ts`, `fixtures/codex-schemas.json`) | Confirmed | When switching `sandbox` to `"workspace-write"` without a cached `savedWorkspaceWritePolicy`, query `config/read` (`{ cwd, includeLayers: false }`, added to `codex-schemas.json`) to resolve the account's `sandbox_workspace_write` (`writable_roots`, `network_access`, `exclude_slash_tmp`, `exclude_tmpdir_env_var`) before committing the switch. |
| 3 | P1 | Keep approval IDs unique across session resumes (`codex-driver.ts`) | Confirmed | Always mint a fresh UUID (`randomUUID()`) for every Taskflow approval/user-input `requestId`, keeping connection-local RPC IDs internal in `pendingByRpcKey` so delayed responses from before resume cannot match new requests. |
| 4 | P2 | Replace stale model and effort fields when resuming Codex (`codex-driver.ts`) | Confirmed | Publish effective startup config (`model`, `effort`, `approvalPolicy`, `sandbox`) from launch options + `thread/resume` response defaults, emitting explicit `""` on resume for any inherited field whose value is unknown so `SdkSessionManager` clears stale replayed overrides. |
| 5 | P2 | Skip queued RPC writes after timeout or abort (`jsonrpc-stdio.ts`) | Confirmed | Pass `() => !settled` into `writeFrame` so requests that time out or abort while queued behind backpressured stdin are never written once stdin drains. |

## Round 4 (`impl-3-review-4.md`)

Reviewer: `gpt-6.2-sol` (Codex Mode A, `impl-3-review-4.md`).

| # | Severity | Finding | Verdict | Action |
|---|---|---|---|---|
| 1 | P1 | Preserve approval policy changes during sandbox lookup (`codex-driver.ts`) | Confirmed | Serialize `setConfig` through a per-session `setConfigQueue` promise chain (catching rejections so later updates are not blocked) so a concurrent `approvalPolicy`/`model` update waits for `config/read` and applies cleanly on top. |
| 2 | P2 | Reject a second response to an in-flight approval (`codex-driver.ts`) | Confirmed | Claim (delete) the pending request from `pendingByRequestId` and `pendingByRpcKey` before awaiting `pending.responder.respond(...)` (restoring only if `!pending.responder.settled` on error) so concurrent desktop/mobile responses cannot double-resolve with conflicting decisions. |
| 3 | P2 | Show both paths when asking users to approve a rename (`codex-driver.ts`) | Confirmed | Record destination `movePath` and per-entry validity on `fileChangesByItemId`, display `- rename <source> -> <destination>` in file-change approval details, omit misleading single-path `filePath` for renames, and restrict `options` to `["deny"]` if either source or destination path is missing. |

## Round 5 (`impl-3-review-5.md`)

Reviewer: `gpt-6.2-sol` (Codex Mode A, `impl-3-review-5.md`).

| # | Severity | Finding | Verdict | Action |
|---|---|---|---|---|
| 1 | P1 | Preserve the scoped token in Codex shell commands (`codex-driver.ts`) | Confirmed | Pass `config: { "shell_environment_policy.set.TASKFLOW_API_TOKEN": scopedApiToken }` over JSON-RPC on both `thread/start` and `thread/resume` (keeping the token off CLI argv and keeping Codex's default `*KEY*`/`*SECRET*`/`*TOKEN*` filtering active for all other variables). Verified against real `codex-cli 0.177.3`. |
| 2 | P1 | Record the child timestamp after spawning it (`jsonrpc-stdio.ts`) | Confirmed | Record `this.startedAt = new Date().toISOString()` immediately after `spawnFn(...)` returns so the child's OS start time never lands in a later wall-clock second than `startedAt` and triggers a false `"reused"` outcome in `process-stopper.ts`. |
| 3 | P2 | Recheck config resets after the sandbox lookup (`codex-driver.ts`) | Confirmed | Re-check model and effort reset preconditions (`modelSentOnPriorTurn || inFlightModelOverrides > 0`, `effortSentOnPriorTurn || inFlightEffortOverrides > 0`) immediately after the async `config/read` pause before committing any state changes. |

## Round 6 (`impl-3-review-6.md`)

Reviewer: `gpt-6.2-sol` (Codex Mode A, `impl-3-review-6.md`).

| # | Severity | Finding | Verdict | Action |
|---|---|---|---|---|
| 1 | P2 | Prevent overlapping Codex turn starts (`codex-driver.ts`) | Confirmed | Guard `drainPendingPrompts` and `turn/completed` drain dispatch against `dispatchingTurn` (letting `sendPrompt`'s `finally` drain once the active `turn/start` settles) and prevent `ensureTurnStarted` from resurrecting `activeTurnId` for an already-completed turn. |
| 2 | P2 | Settle unfinished items when a Codex turn ends (`codex-driver.ts`) | Confirmed | Extract `settleUnfinishedItems(targetTurnId, turnStatus, bypassClosedGuard)` and settle all still-streaming/running items for `turnId` in `turn/completed` before emitting `turn.completed`. |

## Round 7 (`impl-3-review-7.md`)

Reviewer: `gpt-6.2-sol` (Codex Mode A, `impl-3-review-7.md`).

| # | Severity | Finding | Verdict | Action |
|---|---|---|---|---|
| 1 | P2 | Count all model responses in Codex turn usage (`codex-driver.ts`) | Confirmed | Track per-turn cumulative usage baselines (`turnBaselineTotalUsage`, initialized from `latestTotalUsage` at turn start or `total - last` on the first update) and compute turn usage as `total - baseline` so multi-response turns sum all model calls while keeping `session.usage` on cumulative `total`. |
| 2 | P2 | Count created and deleted lines from Codex file content (`codex-driver.ts`) | Confirmed | Add `countContentLines` / `countFileChangeLines` to count raw file content lines as additions for `create` and deletions for `delete`, reserving unified-diff parsing for `edit` and `rename`. |

## Round 8 (`impl-3-review-8.md`)

Reviewer: `gpt-6.2-sol` (Codex Mode A, `impl-3-review-8.md`).

| # | Severity | Finding | Verdict | Action |
|---|---|---|---|---|
| 1 | P2 | Preserve Codex's default-home initialization (`codex-driver.ts`) | Confirmed | Reuse `inheritedAgentHome("codex", baseEnv)` in `buildCodexEnv` so `CODEX_HOME` is left unset when `ctx.accountHomeDir` matches the built-in default home (allowing Codex to initialize `~/.codex` on fresh installs), while still setting `CODEX_HOME` whenever `ctx.env.CODEX_HOME` is supplied or `ctx.accountHomeDir` differs from `inheritedAgentHome`. |
| 2 | P2 | Reject pending RPCs when the stdout pipe closes (`jsonrpc-stdio.ts`) | Confirmed | When stdout reaches EOF while not closing/exited, wait up to 50 ms for `child.exited`; if the child stays alive after stdout EOF, trigger `handleFatalFramingError` to reject all pending RPCs, stop the wedged child tree, and emit `onExit`. |

## Round 9 (`impl-3-review-9.md`)

Reviewer: `gpt-6.2-sol` (Codex Mode A, `impl-3-review-9.md`).

| # | Severity | Finding | Verdict | Action |
|---|---|---|---|---|
| 1 | P2 | Tear down the transport when stdout reads fail (`jsonrpc-stdio.ts`) | Confirmed | Route unexpected stdout `reader.read()` rejections (when child does not exit within 50 ms) through `handleFatalFramingError` so pending RPCs reject, the child process tree is torn down, and `onExit` fires. |
| 2 | P2 | Advertise support for required human approvals (`codex-driver.ts`) | Confirmed | Include `requiredHumanApproval: true` alongside `experimentalApi: true` in `initialize` capabilities so Codex can route `humanCommand` checkpoints to Taskflow. |
| 3 | P3 | Count changed content that resembles a diff header (`codex-driver.ts`) | Confirmed | Track hunk state in `countDiffLines` so lines inside `@@` hunks starting with `+++` or `---` (such as Markdown `----` / `++++`) are counted instead of skipped as file headers. |

## Round 10 (`impl-3-review-10.md`)

Reviewer: `gpt-6.2-sol` (Codex Mode A, `impl-3-review-10.md`).

| # | Severity | Finding | Verdict | Action |
|---|---|---|---|---|
| 1 | P2 | Capture the process tree before closing stdin (`process-stopper.ts`, `jsonrpc-stdio.ts`) | Confirmed | Add optional `beforeSignal?: () => Promise<void>` hook to `StopCallOptions` invoked in `stopCapturedEntries` after capturing/retaining the process tree and before signaling (re-verifying survivors via `runningCaptured` right after); pass graceful stdin-close + grace wait via `beforeSignal` in `JsonRpcStdioClient.close()` so descendants in separate process groups are captured before stdin EOF and terminated even if the parent exits immediately on EOF. |
| 2 | P3 | Count header-like content inside diff hunks (`codex-driver.ts`) | Confirmed | Only skip `--- ` / `+++ ` header lines outside `@@` hunks (or at line 0 of headerless diffs) in `countDiffLines` so replacing `-- ...` with `++ ...` inside a hunk counts as 1 deletion and 1 addition. |

## Round 11 (`impl-3-review-11.md`)

Reviewer: `gpt-6.2-sol` (Codex Mode A, `impl-3-review-11.md`).

| # | Severity | Finding | Verdict | Action |
|---|---|---|---|---|
| 1 | P2 | Capture the process tree before closing stdin on transport failure (`jsonrpc-stdio.ts`) | Confirmed | In `handleFatalFramingError`, run `stopRecordedProcessTree()` BEFORE `endStdinSafe(50)` so descendants in separate process groups are captured and stopped even if the child exits immediately on stdin EOF. |
| 2 | P2 | Clear pending approvals when the RPC write pipe fails (`jsonrpc-stdio.ts`, `codex-driver.ts`) | Confirmed | Treat `child.writeStdin` errors while not closing as fatal transport failures (`handleFatalFramingError`), and emit `request.resolved` in `CodexAppServerDriver.respondRequest` when a settled responder's write fails so pending approval cards are never stranded. |

## Round 12 (`impl-3-review-12.md`)

Reviewer: `gpt-6.2-sol` (Codex Mode A, `impl-3-review-12.md`).

| # | Severity | Finding | Verdict | Action |
|---|---|---|---|---|
| 1 | P2 | Capture the process tree before canceling stdout (`jsonrpc-stdio.ts`) | Confirmed | Defer `cancelReader(this.stdoutReader)` and `cancelReader(this.stderrReader)` in `handleFatalFramingError` until after `stopRecordedProcessTree()` finishes so canceling stdout never triggers a premature SIGPIPE exit before descendants in separate process groups are captured. |
| 2 | P2 | Reject approval replies that are not sent during forced stop (`jsonrpc-stdio.ts`, `codex-driver.ts`) | Confirmed | Make `createServerResponder` `respond()` / `reject()` throw when `closed || closing || fatalError` instead of returning silently, and reject `CodexAppServerDriver.respondRequest` immediately while `closed || closing || forceStopping` so an unsent approval decision is never reported as accepted. |

## Round 13 (`impl-3-review-13.md`)

Reviewer: `gpt-6.2-sol` (Codex Mode A, `impl-3-review-13.md`).

| # | Severity | Finding | Verdict | Action |
|---|---|---|---|---|
| 1 | P2 | Revoke the scoped token as soon as the Codex transport fails (`jsonrpc-stdio.ts`) | Confirmed | Call `this.notifyProcessExit(this.childExitCode ?? 1)` synchronously inside `handleFatalFramingError` before starting process-tree teardown so scoped credentials revoke immediately while `onExit` remains deferred until teardown confirms. |
| 2 | P2 | Reject queued approval replies when shutdown starts (`jsonrpc-stdio.ts`) | Confirmed | Recheck `this.closing || this.closed || this.fatalError` inside `writeFrame` immediately before calling `this.child.writeStdin(encoded)` so queued replies behind a stalled stdin write reject instead of sending after `close()` begins. |

## Round 14 (`impl-3-review-14.md`)

Reviewer: `gpt-6.2-sol` (Codex Mode A, `impl-3-review-14.md`).

| # | Severity | Finding | Verdict | Action |
|---|---|---|---|---|
| 1 | P2 | Track detached tool processes before Codex exits (`jsonrpc-stdio.ts`, `process-stopper.ts`, `codex-driver.ts`) | Confirmed | Added `captureOnly?: boolean` and `supportsCaptureOnly: true` to `createProcessStopper()` (with stop-epoch guard and dead descendant PGID pruning), live `captureDescendants()` + throttled activity snapshots + in-flight capture wait in `JsonRpcStdioClient`, and active-turn / tool-item descendant snapshot polling in `CodexAppServerDriver`, with regression tests across all three layers. |

## Round 15 (`impl-3-review-15.md`)

Reviewer: `gpt-6.2-sol` (Codex Mode A, `impl-3-review-15.md`).

| # | Severity | Finding | Verdict | Action |
|---|---|---|---|---|
| 1 | P2 | Honor the descendant snapshot interval during streaming (`jsonrpc-stdio.ts`, `codex-driver.ts`) | Confirmed | Replaced the unconditional 150ms follow-up in `JsonRpcStdioClient.scheduleAutoDescendantCapture` with a strict leading+trailing throttle honoring `descendantCaptureIntervalMs`, and added `minIntervalMs` support on `captureDescendants()` so `CodexAppServerDriver`'s active-turn interval and `outputDelta` share the same throttle clock while tool starts (`item/started`) keep their one-shot immediate + 150ms snapshot. Added a rapid-delta streaming throttle regression test. |

## Round 16 (`impl-3-review-16.md`)

Reviewer: `gpt-6.2-sol` (Codex Mode A, `impl-3-review-16.md`).

| # | Severity | Finding | Verdict | Action |
|---|---|---|---|---|
| 1 | P2 | Keep shutdown waiting while Codex teardown is queued (`jsonrpc-stdio.ts`) | Confirmed | Registered a pre-capture discovery barrier and abort controller synchronously in `stopRecordedProcessTree()` before awaiting `inFlightCapture`, tracked `forceEscalateRequested` so newly launched stop ops immediately honor prior force escalation, and looped `waitForPendingSignals()` across newly added discovery/force/signal barriers so handoff from pre-capture wait to `launchUnderlyingStopOp` has zero unprotected gap. |
| 2 | P2 | Mark unfinished turns failed when the transport fails (`codex-driver.ts`) | Confirmed | Checked `info.exitCode === 0 && !info.error` when settling unfinished items/turn in `rpc.onExit` so transport diagnostics always fail unfinished turns even when the child exits with code 0. |
| 3 | P2 | Back off process scans while Codex waits for approval (`codex-driver.ts`) | Confirmed | Restricted periodic descendant polling to actively running tool items (`hasActivelyRunningTool()`), tracked `itemId` on pending requests so tools paused on approval stop polling (zero scans while unattended), and resumed capture immediately once an approval is granted. |
| 4 | P2 | Evict completed turns from the driver's item cache (`codex-driver.ts`) | Confirmed | Evicted completed items from `activeItemsById` / `itemCreatedAt` / `fileChangesByItemId` on `item/completed` and added `evictTurnCache(turnId)` on `turn/completed` (and `evictTurnCache(null)` on exit/close) so completed multi-turn output never accumulates in driver memory. |

## Round 17 (`impl-3-review-17.md`)

Reviewer: `gpt-6.2-sol` (Codex Mode A, `impl-3-review-17.md`).

| # | Severity | Finding | Verdict | Action |
|---|---|---|---|---|
| 1 | P2 | Preserve prompt deduplication until `turn/start` settles (`codex-driver.ts`) | Confirmed | Deferred `evictUserMessageDedup(targetTurnId)` while `dispatchingTurn` is true and evicted it in `dispatchTurn()` after checking `userMessageIdByTurn.has(returnedTurnId)` when `completedTurnIds.has(returnedTurnId)` is already set, preventing duplicate fallback `user_message` emission when `turn/start` reply, native `userMessage`, and `turn/completed` arrive in one stdout chunk. |
| 2 | P2 | Do not track approved checkpoints as running commands (`codex-driver.ts`) | Confirmed | Stopped inserting `pending.itemId` into `runningToolItemIds` when approving `command_approval` (only actual `item/started` tool items and `outputDelta` populate `runningToolItemIds`), so approving a `humanCommand` checkpoint never leaves a stale ID polling during subsequent unattended waits. |

## Round 18 (`impl-3-review-18.md`)

Reviewer: `gpt-6.2-sol` (Codex Mode A, `impl-3-review-18.md`).

| # | Severity | Finding | Verdict | Action |
|---|---|---|---|---|
| 1 | P2 | Retry teardown after an unexpected Codex exit (`jsonrpc-stdio.ts`) | Confirmed | Removed the early `if (this.treeStopFailedError !== null) return false` short-circuit in `waitForConfirmedTreeTeardown()` (and allowed retry after a failed `inFlightTreeStop`) so `watchChildExit()` retries teardown once after the child exits instead of deferring `onExit` indefinitely. |
| 2 | P2 | Verify process exit after an explicit Force Stop (`process-stopper.ts`, `jsonrpc-stdio.ts`) | Confirmed | Separated explicit Force Stop (`skipTermSignal` in `StopCallOptions`) from shutdown-budget expiration (`escalateSignal`), so `close({ force: true })` skips `beforeSignal` and SIGTERM to escalate straight to SIGKILL while still honoring bounded post-SIGKILL exit verification (`killGraceMs`). |

## Round 19 (`impl-3-review-19.md`)

Reviewer: `gpt-6.2-sol` (Codex Mode A, `impl-3-review-19.md`).

| # | Severity | Finding | Verdict | Action |
|---|---|---|---|---|
| 1 | P2 | Exclude session-level errors when checking for prior Codex turns (`session-lifecycle.ts`) | Confirmed | Updated `hasPriorSdkTurns` to count `item.upsert` / `item.delta` only when their `turnId` is a non-empty native turn ID (`!== "session"`), so session-level errors emitted before any native turn starts do not block unused-session rollout recovery on resume. Added unit test coverage. |
