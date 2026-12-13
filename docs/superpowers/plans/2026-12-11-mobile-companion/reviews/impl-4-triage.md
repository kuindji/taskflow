# Section 4 Implementation Review Triage

## Round 1 (`impl-4-review.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P1 | Honor Antigravity's terminal `sandbox` setting in SDK mode | Confirmed | Verified `agy acp` supports `--sandbox` and `--sandbox=false`; pass `--sandbox` when `sandbox === true` and `--sandbox=false` when `sandbox === false` in `AcpDriver` argv. |
| 2 | P1 | Keep Antigravity `auto` / `accept-edits` mode behind the workspace guard | Confirmed | Map Antigravity `"auto"` and `"accept-edits"` (alongside `"manual"`) to native ACP mode `"default"` on both startup and runtime `setConfig` so `agy` always routes permissions through `session/request_permission` and Taskflow's `workspace-guard.ts`. Preserve logical mode in `session.config`. |
| 3 | P2 | Acknowledge ACP prompts without waiting for the whole turn | Confirmed | Have `handle.sendPrompt(text)` synchronously create/start the turn (or enqueue) and kick off `session/prompt` in the background rather than awaiting full turn completion inside `SDK_SESSION_PROMPT`. |
| 4 | P2 | Emit final ACP turn events before suppressing output on teardown | Confirmed | Allow terminal `request.resolved`, final `item.upsert` (streaming messages and running tools), and `turn.completed` events to emit before marking `closed = true` in `close()`, `interrupt({ force: true })`, and `onExit`. |
| 5 | P2 | Preserve separate ACP messages within a turn | Confirmed | Track assistant and reasoning items in per-turn `Map<string, TrackedTextMessage>` keyed by `messageId` (scoped by `turnId` for item ID uniqueness) and finalize every still-streaming message at turn end. |
| 6 | P2 | Inject Taskflow context on the first prompt after an empty resume | Confirmed | On resume, keep `systemPromptInjected = false` when `ctx.resumeHasPriorTurns === false` and no native injection was used so the first real prompt after an empty resume receives `<taskflow-context>`. |

## Round 2 (`impl-4-review-2.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P1 | Apply Antigravity's approval guard to custom mode changes via `setConfig.options` | Confirmed | Route `setConfig.options` entries matching the advertised mode config option (or `"mode"`) through the shared mode-setting helper so Antigravity `"auto"`/`"accept-edits"` always stays in native `"default"` with workspace guard active. |
| 2 | P2 | Include streamed `tool_call_content_chunk` diff paths in workspace approval checks | Confirmed | Extract `changedPaths` via `extractAcpToolCallPaths` in `normalizeSessionUpdate` for `tool_call_content_chunk` (failing closed to `"unknown"` on unparseable diffs) and merge into tracked `acpToolCall.changedPaths`. |
| 3 | P2 | Require confirmation before granting persistent `allow_always` under workspace auto-approval | Confirmed | Workspace-scoped auto-approval uses strictly `allow_once`; if only `allow_always` is offered, fall through to user approval prompt. |
| 4 | P2 | Scope ACP plan (and tool) item IDs to their turn | Confirmed | Scope canonical plan item IDs as `${turnId}:plan:${planId}` (and tool item IDs as `${turnId}:tool:${toolCallId}`) so multi-turn transcripts never overwrite earlier turns. |
| 5 | P2 | Retain ACP `configOptions` announced via notification during `session/resume` | Confirmed | Preserve notification-supplied `configOptions`/`modes`/`models` unless the `session/resume` (or `session/new`) RPC response explicitly supplies non-empty replacements. |
| 6 | P2 | Record cancelled ACP v2 turns as `"interrupted"` when `state_update { state: "idle" }` omits `stopReason` | Confirmed | Track `cancelRequested` on `ActiveTurnState`; when `state_update { state: "idle" }` omits `stopReason` after `session/cancel`, default to `"cancelled"` while preserving any explicit peer `stopReason`. |

## Round 3 (`impl-4-review-3.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P1 | Keep Kimi `auto` mode behind the workspace guard | Confirmed | Verified Kimi 0.29.2 `ACP_MODES` treats native `"auto"` as fully autonomous without permission callbacks. Route Kimi mode updates (startup, `setConfig.mode`, `setConfig.options`, `setConfig.permissionMode`) through the shared guarded-mode mapping so native mode stays `"default"` while Taskflow enforces workspace auto-approval. |
| 2 | P2 | Preserve Kimi's `AskUserQuestion` question text and answer choices | Confirmed | Verified Kimi 0.29.2 bridges `AskUserQuestion` over `session/request_permission` with question text in `toolCall.content` and multiple `allow_once` choice options (`q0_opt_*`) + `q0_skip`. Detect question-style permission requests in `normalizePermissionRequest`, never auto-approve them, emit canonical `user_input` requests, and return the chosen option's opaque `optionId`. |
| 3 | P2 | Cancel ACP approvals still undergoing async workspace checks | Confirmed | Capture `requestTurn = activeTurn` before awaiting `checkPathInsideWorkspace` and cancel the request if `requestTurn.cancelRequested || requestTurn.settled` or teardown began before the check completed. |
| 4 | P2 | Preserve ACP v1 message order around tool calls | Confirmed | Finalize and reset active ID-less assistant/reasoning segments at `tool_call` boundaries so post-tool ID-less chunks create a new message item after the tool call. |
| 5 | P2 | Retain full ACP command/tool output for `getItemDetail` paging | Confirmed | Removed the premature 8,000-char tail clip in `acp-protocol.ts` so full output reaches `SdkSessionManager` for `.sdk.jsonl` retention and `getItemDetail` paging. |
| 6 | P2 | Surface unsupported Antigravity Remote Control launches | Confirmed | Verified `agy acp --help` has no `--remote-control` flag. Reject Antigravity SDK launches when `remoteControl: true` with a clear actionable error before spawning. |
| 7 | P2 | Update `acp-agents.json` fixtures with real captured `session/load` / `session/resume` responses and Kimi 0.29.2's real `configOptions` + `AskUserQuestion` shapes | Confirmed | Captured real `session/load` and `session/resume` responses from `opencode v2.0.29` and `agy 1.5.30`, updated Kimi 0.29.2 fixture to match its real `configOptions` / `CANONICAL_OPTIONS` / `AskUserQuestion` shapes, and kept a dedicated legacy-v1 fallback test in `acp-protocol.test.ts`. |

## Round 4 (`impl-4-review-4.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P1 | Enforce manual approvals on default Kimi SDK launches | Confirmed | Explicitly apply native mode `"default"` on every Kimi launch (even when `ctx.agentOptions` or `permissionMode` is omitted for Taskflow's default Manual mode) so Kimi cannot inherit Auto/YOLO from its own config. |
| 2 | P2 | Show Kimi's proposed plan (`ExitPlanMode`) before asking for approval and preserve distinct Revise / Reject and Exit options | Confirmed | Detect `ExitPlanMode` / `plan_*` requests in `normalizePermissionRequest`, extract `proposedPlanMarkdown` from `toolCall.content`, emit a `proposed_plan` item before opening the request, and preserve all distinct approve/revise/reject options as selectable choices returning exact opaque `optionId`s. |
| 3 | P2 | Preserve OpenCode's reported `totalCostUsd` when a turn completes | Confirmed | Merge `sessionUsage`, `turn.usage`, and prompt-response `usage` cleanly on `turn.completed` so cumulative `totalCostUsd` from `usage_update` is never overwritten by a cost-free prompt response. |

## Round 5 (`impl-4-review-5.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P1 | Require confirmation for shell (`execute`) requests under workspace auto-approval even when `locations` carries `cwd` | Confirmed | Restrict workspace auto-approval strictly to file-targeted tool kinds (`edit`, `delete`, `move`, `read`), never `execute`/command or generic `other`/`fetch` tools, matching `t3code`'s `clientPolicy.ts`. |
| 2 | P2 | Pass Taskflow instructions when loading Antigravity sessions via v1 `session/load` | Confirmed | Forward `_meta: antigravityMeta` on `session/load` as well as `session/new` / `session/resume`, and mark `systemPromptInjected = true` only when the executed RPC actually sent `antigravityMeta`. |

## Round 6 (`impl-4-review-6.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P1 | Route OpenCode 2.0.29 shell & file approvals through Taskflow | Confirmed | Pass `permission: { bash: "ask", edit: "ask", write: "ask", external_directory: "ask" }` (explicitly `"ask"`, never `"allow"`) in `OPENCODE_CONFIG_CONTENT` so OpenCode's default Build rules never bypass `session/request_permission`. |
| 2 | P2 | Surface OpenCode's `elicitation/create` interactive questions | Confirmed | Adapted `t3code/packages/provider-acp/src/server/elicitationForm.ts` into `acp-elicitation.ts`, advertised `elicitation: { form: {} }` in `buildInitializeParams`, bridged `elicitation/create` and `session/elicitation` to `user_input` requests, and handled `elicitation/complete`. |
| 3 | P2 | Label Kimi's verified session-only `approve_always` grant as `allow_session` | Confirmed | In `normalizePermissionRequest`, map Kimi's verified `approve_always` (`"Approve for this session"`) to `"allow_session"` while returning the exact opaque `approve_always` ID; keep `"allow_always"` for all other agents. |

## Round 7 (`impl-4-review-7.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P1 | Enforce Taskflow approvals over OpenCode's per-agent `build` rules | Confirmed | Verified `OPENCODE_CONFIG_CONTENT` accepts both top-level `permission` and `agent.build.permission` with `"ask"` rules for `bash`, `edit`, `write`, `external_directory`, overriding OpenCode 2.0.29's default `build` allow rules. |
| 2 | P2 | Clear pending requests when the ACP peer sends `$/cancel_request` | Confirmed | Track `rpcRequestId` on every pending request (and `cancelledRpcRequestIds` for in-flight workspace checks) and handle `$/cancel_request` / `$/cancelRequest` notifications by removing the request and emitting `request.resolved`. |
| 3 | P2 | Validate elicitation JSON-schema constraints before settling the request | Confirmed | Enforce `minimum`, `maximum`, `exclusiveMinimum`, `exclusiveMaximum`, `multipleOf` on numeric fields and `minLength`, `maxLength`, `pattern` on text fields in `acp-elicitation.ts` so invalid values throw before removing `pendingRequests`. |
| 4 | P2 | Keep cumulative OpenCode cost out of per-turn `turn.completed.usage` | Confirmed | Emit per-turn token usage on `turn.completed` without copying cumulative `sessionUsage.totalCostUsd` onto each turn, then emit `session.usage` with cumulative cost immediately afterward so `SdkSessionManager` retains session cost without inflating per-turn costs. |
| 5 | P2 | Preserve Kimi slash commands on the first prompt | Confirmed | When `text.trimStart().startsWith("/")`, defer `<taskflow-context>` injection until the first non-slash model prompt so local slash commands like `/help` execute locally. |

## Round 8 (`impl-4-review-8.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P1 | Enforce Taskflow approvals for custom OpenCode primary agents | Confirmed | Pin `default_agent: "build"` and gate both `agent.build.permission` and `agent.plan.permission` in `OPENCODE_CONFIG_CONTENT`; force startup off any non-`build`/`plan` mode onto `"build"` and reject `setConfig` switches to custom OpenCode agents whose external rules could bypass ACP approvals. |
| 2 | P2 | Preserve first-prompt context after a slash-only resume | Confirmed | Add `hasPriorNonSlashUserPrompt(records)` in `session-lifecycle.ts` and `resumeHasPriorModelPrompt?: boolean` on `SdkDriverStartContext`; keep `systemPromptInjected = false` on resume when only slash commands ran previously. |
| 3 | P2 | Reject invalid answers to optional ACP form fields | Confirmed | Distinguish omitted answers from supplied invalid answers in `acp-elicitation.ts` so invalid values on optional fields return `undefined` (rejecting the submission) instead of silently dropping them. |
| 4 | P2 | Honor advertised legacy `loadSession` in mixed ACP handshakes | Confirmed | Set `supportsLoadSession: v1LoadSession` independently of `protocolGeneration` in `parseInitializeResult`. |

## Round 9 (`impl-4-review-9.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P1 | Enforce OpenCode approvals after native slash-command agent switches | Confirmed | In OpenCode 2.0.29 ACP, only `/compact` routes directly to `session.compact`; all other slash commands (including overridden `init`/`review` or nested `/a/b` commands) dispatch via `session.command` and can select an ungated custom agent. Reject all OpenCode slash commands except `/compact`, tracking `available_commands_update` to catch nested command names while still allowing ordinary absolute paths. |
| 2 | P2 | Show Kimi's action details from `toolCall.content` before asking for approval | Confirmed | Fall back to `parsedToolCall.outputText` for `detail` in `normalizePermissionRequest` when `params.description`, `command`, and `changedPaths` are absent. |
| 3 | P2 | Complete legacy turns after a mixed ACP handshake (`info` + legacy `loadSession`) | Confirmed | Gate v2 `state_update` turn completion on `capabilities.supportsV2Resume` (`capabilities.session`) rather than `protocolGeneration === 2`, so mixed handshakes complete on `session/prompt` `stopReason`. |
| 4 | P2 | Keep Taskflow context armed when the first prompt is rejected (live and on resume) | Confirmed | Set `systemPromptInjected = true` only after `session/prompt` accepts the context-bearing turn without error, and update `hasPriorNonSlashUserPrompt` to require evidence of a non-failed / agent-accepted turn. |
| 5 | P2 | Treat pasted absolute paths (`/Users/...`) as model input rather than slash commands | Confirmed | Use shared `isSlashCommandText()` requiring a single leading `/` with no further `/` in the command token in both `acp-driver.ts` and `session-lifecycle.ts`. |

## Round 10 (`impl-4-review-10.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P1 | Enforce ACP approvals for OpenCode subagents | Confirmed | Deny subagent delegation (`task: "deny"`) at global, `agent.build`, and `agent.plan` scope in `OPENCODE_CONFIG_CONTENT` so project-defined subagents with native allow rules cannot bypass Taskflow's approval policy. |
| 2 | P1 | Preserve OpenCode Plan mode's read-only restrictions | Confirmed | Remove `edit`/`write` from top-level `OPENCODE_CONFIG_CONTENT.permission` (keep them on `agent.build.permission` only) and set `agent.plan.permission.edit` to `{ "*": "deny", "~/.opencode/plan/*": "ask" }` so Plan continues to deny repository edits natively. |
| 3 | P2 | Retry Taskflow context after a cancelled first prompt with no agent output | Confirmed | Only mark `systemPromptInjected = true` on `"completed"` turns or `"interrupted"` turns that produced agent output; mirror the same rule in `hasPriorNonSlashUserPrompt` (`status === "completed"` or non-error agent item). |
| 4 | P2 | Publish shared OpenCode instruction files atomically | Confirmed | Use `writeFileAtomic` in `writeAgentInstructionFile` (`internal-agent-skill.ts`) so concurrent OpenCode sessions never observe truncated instruction files. |
| 5 | P2 | Keep OpenCode context occupancy (`usage_update.used`) separate from `inputTokens` | Confirmed | Stop mapping `usage_update.used` to `inputTokens` in `extractUsageFromObject`, preserving `cost` (`totalCostUsd`) while populating `inputTokens` only from explicit input-token fields. |

## Round 11 (`impl-4-review-11.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P1 | Enforce workspace approvals despite Antigravity's saved grants | Disputed (CLI constraint) | Verified on installed `agy 1.5.30`: `agy acp` does not accept `--settings` and exposes no native mode or `_meta` flag stricter than `"default"` (aside from read-only `"plan"`) that suppresses user-saved `permissions.allow` grants without changing `--app-data-dir`/`--cli_dir_name` (which breaks auth and conversation resume). Per `04-driver-acp.md` L45 and `design.md` L180, `workspace-guard.ts` applies to client-mediated `session/request_permission` operations, and Antigravity's `"allow_always"` explicitly persists grants to Antigravity settings. Clarified the `mapGuardedModeToAcp` comment so it does not overstate the guarantee. |
| 2 | P2 | Include Taskflow context when the first Kimi prompt runs a skill | Confirmed | Track `available_commands_update` in `AcpDriver`; when a Kimi first prompt matches an advertised skill command outside `KIMI_LOCAL_BUILTIN_COMMANDS` (`compact`/`status`/`usage`/`mcp`/`tasks`/`help`), append `<taskflow-context>` in the skill args separated by an ASCII space so Kimi 0.29.2's `parseSlashInput` still dispatches `activateSkill` while delivering Taskflow context on the model turn. |
| 3 | P2 | Validate OpenCode form formats (`email`, `uri`, `date`, `date-time`) before submitting answers | Confirmed | Validate `format: "email" | "uri" | "date" | "date-time"` in `acp-elicitation.ts` before accepting answers so invalid values reject while keeping the pending request active for retry. |
| 4 | P2 | Render aggregate ACP patches only once across multi-file `changes` | Confirmed | Attach aggregate `item.patch` only once in `extractToolCallContentAndDiffs` (`acp-protocol.ts`) while keeping every per-file `change.path` and `operation` for containment checks and file lists. |

## Round 12 (`impl-4-review-12.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P1 | Reject OpenCode launches with no guarded agent available | Confirmed | On OpenCode startup, require a verified switch to built-in `"build"` or `"plan"` (or reject startup if neither is available or the switch does not land on `"build"`/`"plan"`). |
| 2 | P1 | Preserve explicit OpenCode denials when forcing confirmation | Confirmed | Replace `OPENCODE_CONFIG_CONTENT` `edit`/`write`/`bash`/`external_directory` rule overrides with a verified OpenCode 2.0.29 server plugin (`permission.hook("evaluate")`) loaded via `OPENCODE_CONFIG_CONTENT.plugins` (keeping `permission: { task: "deny" }`). Because OpenCode evaluates explicit `deny` rules before calling `permission.hook("evaluate")`, project and Plan-mode denials stay intact while every non-denied `allow` on `shell`/`edit`/`external_directory` upgrades to `"ask"`. |
| 3 | P2 | Keep legacy config setters available after a mixed ACP handshake | Confirmed | Add `allowLegacySetters` to `selectConfigSetterRpc` (and pass `!capabilities.supportsV2Resume` from `AcpDriver`) so peers with v2 `info` and legacy `loadSession` still fall back to `session/set_model` / `session/set_mode`. |
| 4 | P2 | Classify Kimi slash commands using the exact text sent to the peer | Confirmed | Check `text.startsWith("/")` without leading-whitespace trimming in both `AcpDriver` and `isSlashCommandText`, matching Kimi 0.29.2's `parseSlashInput` so leading-space input like `"  /help"` receives `<taskflow-context>`. |
| 5 | P2 | Preserve deletions in OpenCode file-change items | Confirmed | Add `resolveDiffOperationsFromRawInput` in `acp-protocol.ts` (invoked on `normalizeToolCallPayload` and `mergeAcpToolCall`) to map `rawInput.patchText` headers (`*** Delete File:`, `*** Add File:`, `*** Move to:`) and `delete`/`move` tool kinds onto v1 diff blocks. |

## Round 13 (`impl-4-review-13.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P1 | Restore the effective approval policy on resume and publish it in `session.config` | Confirmed | Add `extractLastSdkSessionConfig` in `session-lifecycle.ts`, pass `resumeConfig?: SdkSessionConfig` on `SdkDriverStartContext`, restore `approvalPolicyMode`/`currentPermissionMode`/`logicalGuardedMode` from `resumeConfig` before falling back to initial `agentOptions`, and always publish `permissionMode` in `buildConfigSnapshot()`. |
| 2 | P2 | Normalize config IDs before applying mode safeguards in `setConfig.options` | Confirmed | Trim `configId` in `setConfig.options` before matching `modeOptionId`/`"mode"` so padded IDs like `" mode "` route through `applyModePatch`. |
| 3 | P2 | Match Kimi's case-sensitive ACP skill aliases (`skill:<name>` -> `/<name>`) | Confirmed | Use case-sensitive `availableCommands` lookup checking both `cmdName` (excluding built-ins) and `skill:${cmdName}` to match Kimi 0.29.2's `resolveSkillCommand`. |
| 4 | P2 | Surface ACP refusals (`stopReason: "refusal"`) instead of reporting success | Confirmed | Treat `stopReason: "refusal"` as `status: "failed"` with a clear default error message when `error` is absent, across both v1 and v2 turn settlement. |

## Round 14 (`impl-4-review-14.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P2 | Recheck approval policy after async workspace validation | Confirmed | Recheck `approvalPolicyMode === "workspace" || approvalPolicyMode === "bypass"` after awaiting `checkPathInsideWorkspace` so switching to Manual mid-validation falls through to user confirmation. |
| 2 | P2 | Detect ACP v2 `capabilities.session` in mixed handshakes omitting `info` | Confirmed | Treat `capabilities.session` as sufficient for `protocolGeneration: 2` and `supportsV2Resume: true` even when legacy `agentCapabilities` is present and `info` is omitted. |
| 3 | P2 | Accumulate session token totals separately from per-turn usage | Confirmed | Track `cumulativeTurnUsage` across completed turns in `AcpDriver` so `session.usage` reports cumulative input/output/cache tokens + cumulative cost while `turn.completed.usage` keeps per-turn counts. |
| 4 | P2 | Wait for Kimi initial `available_commands_update` before dispatching a launch skill prompt | Confirmed | Add a bounded one-shot waiter (`kimiCommandsWaitTimeoutMs`, default 500ms, cancelable on interrupt/close) triggered only for Kimi non-builtin slash commands before initial `available_commands_update` arrives. |

## Round 15 (`impl-4-review-15.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P1 | Require the OpenCode approval plugin to be active on startup | Confirmed | Pass per-launch `TASKFLOW_OPENCODE_PLUGIN_READY_FILE` + `TASKFLOW_OPENCODE_PLUGIN_READY_NONCE` to the OpenCode approval plugin so `setup(api)` writes the nonce after registering `permission.hook("evaluate")`, and verify (then clean up) the nonce file after session setup or fail startup. |
| 2 | P2 | Do not advertise OpenCode's `allow_always` choice when the approval hook cannot honor persistent grants | Confirmed | Filter out `"allow_always"` from presented OpenCode approval options whenever `"allow_once"` is offered (preserving `"allow_always"` on Antigravity and `"allow_session"` on Kimi). |
| 3 | P2 | Preserve cumulative token counts across ACP resume | Confirmed | Add `extractLastSdkSessionUsage` in `session-lifecycle.ts`, pass `resumeUsage?: SdkUsageTotals` on `SdkDriverStartContext`, and seed `sessionUsage` + `cumulativeTurnUsage` from `ctx.resumeUsage`. |
| 4 | P2 | Clear reasoning `effort` when the selected model omits `thought_level` | Confirmed | Emit `effort: ""` clear sentinel from `syncConfigFromOptions` when `configOptions` replaces earlier options without a `thought_level` option (handled by `SdkSessionManager` and `extractLastSdkSessionConfig`). |
| 5 | P3 | Remember context delivered by completed Kimi skill commands across resume | Confirmed | Update `hasPriorNonSlashUserPrompt` in `session-lifecycle.ts` to recognize accepted non-builtin slash commands that did not fail with `"Unknown ACP command: /..."` as having delivered context. |

## Round 16 (`impl-4-review-16.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P2 | Reject startup if the peer exits during OpenCode plugin verification or post-handshake setup | Confirmed | Record `startupExitInfo` / `processExitedDuringStartup` in `onExit`/`onProcessExit` while `!started`, and throw before publishing the handle if the peer exited during startup. |
| 2 | P2 | Keep delayed ACP v2 `session/resume` initial `idle` state sync from completing the next prompt | Confirmed | Track `awaitingResumeStateSync` across v2 `session/resume` and consume a single delayed bare `idle` (no `stopReason`/`usage`/`error`/agent output) while keeping genuine pre-ack completions working. |
| 3 | P2 | Restore saved reasoning effort on OpenCode and Kimi resume | Confirmed | Reapply compatible `ctx.resumeConfig.effort` after restoring the model on OpenCode and Kimi startup when the peer advertises a matching `thought_level` option. |

## Round 17 (`impl-4-review-17.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P2 | Revoke ACP credentials immediately when the peer exits during startup | Confirmed | Fire `callbacks.onProcessExit?.()` in `notifyProcessExit()` even while `!started` so `session-lifecycle` revokes the scoped token immediately during startup failure/teardown. |
| 2 | P2 | Clear `awaitingResumeStateSync` on replayed v2 `state_update` so bare foreground `idle` completes | Confirmed | Handle `update.kind === "state_update" && isReplay` before the generic replay suppression return so the first foreground prompt's bare `idle` is not discarded. |
| 3 | P2 | Include `rpc.notify("session/cancel")` inside the `interruptTimeoutMs` deadline | Confirmed | Race `Promise.all([cancelNotify, targetTurn.turnDonePromise])` against `interruptTimeoutMs` so a wedged stdin write still times out on schedule. |
| 4 | P2 | Keep accumulating per-turn cost across turns when peer does not send cumulative `usage_update` | Confirmed | Track `peerReportedCumulativeCostUsd` separately from `cumulativeTurnUsage.totalCostUsd` so per-turn costs sum across turns (`$0.10 + $0.20 = $0.30`) while peer-reported cumulative `usage_update.cost` still wins when present. |

## Round 18 (`impl-4-review-18.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P1 | Preserve the effective approval policy and cumulative usage through `.sdk.jsonl` log compaction | Confirmed | Synthesize pinned `session.config` and `session.usage` checkpoints from discarded prefix lines inside `TaskStore.compactSdkLogBuffer` (`task-store.ts`) so compaction never drops mid-session policy changes or usage totals. |
| 2 | P2 | Do not stall when an ACP v2 peer resumes without a state-sync notification and completes with a bare `idle` | Confirmed | Replace permanent discard of ambiguous bare `idle` after v2 `session/resume` with a short bounded grace timer (`resumeIdleGraceMs`, default 50ms) that cancels immediately if `running` or agent output arrives and otherwise completes the turn cleanly. |
| 3 | P2 | Persist Kimi's mode when `ExitPlanMode` exits Plan mode | Confirmed | Emit updated `session.config` restoring the active non-plan mode when Kimi `ExitPlanMode` receives Approve or Reject-and-Exit, while keeping `mode: "plan"` on Revise. |
| 4 | P2 | Inject Taskflow context into Kimi prompts starting with parameterized routes (`/api/users/:id`) | Confirmed | Match Kimi 0.29.2's `packages/acp-adapter/src/slash.ts` `parseSlashInput` (`if (name.includes("/")) return null`) without the TUI colon exception so routes with `:` and `/` are treated as ordinary model input. |

## Round 19 (`impl-4-review-19.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P2 | Keep delayed ACP v2 resume `idle` from completing the next turn regardless of model latency | Confirmed | Replace the 50ms timer with causal `promptAcked` gating: consume a pre-ack bare `idle` emitted by `session/resume` before `session/prompt` is acknowledged (never timing out while waiting for a slow reply), while any post-ack bare `idle` completes immediately. |
| 2 | P2 | Emit `item.delta` (`field: "content"`) for streamed ACP `file_read` chunks | Confirmed | Emit `item.delta` with `field: "content"` on `tool_call_content_chunk` for `file_read` items instead of re-emitting full accumulated `item.upsert` payloads. |

## Round 20 (`impl-4-review-20.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P2 | Preserve pre-ack bare `idle` turn completion after ACP v2 resume | Confirmed | Remove the heuristic `awaitingResumeStateSync` discard branch so `AcpDriver` matches `t3code/packages/effect-acp/src/client.ts:833-850` and `04-driver-acp.md` L42: replayed (`_meta.isReplay: true`) and pre-prompt `state_update`s are ignored, while any non-replay `state_update: idle` arriving while a foreground turn is armed completes the turn whether before or after `session/prompt` ack. |
| 2 | P2 | Check both endpoints before auto-approving ACP `copy` changes | Confirmed | Require both source (`oldPath`/`sourcePath`/`from`/`source`) and destination (`path`) for `copy` changes in `extractAcpToolCallPaths` (`workspace-guard.ts`), failing closed to `"unknown"` when either endpoint is missing. |

## Round 21 (`impl-4-review-21.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P1 | Revalidate streamed target paths before sending workspace auto-approval | Confirmed | Loop over `readLatestChangedPaths()` against a `verifiedInside` set in `handlePermissionServerRequest`, re-checking any newly streamed paths (and failing closed on `"unknown"`) synchronously before calling `responder.respond`. |
| 2 | P2 | Keep the peer's valid model on resume when the saved model override was removed from the catalog | Confirmed | Add `applyStartupModel` checking advertised model options on resume (and tolerating model-setter rejection when a valid peer `currentModel` exists) so unavailable saved models never block session resume. |
| 3 | P2 | Preserve every file path and operation in multi-file patches | Confirmed | Add `buildCanonicalToolItems` in `acp-driver.ts` emitting a separately identified `file_change` item per diff entry (`itemId` and `${itemId}:file-${idx}`) with its own path, operation (`create`/`edit`/`delete`/`rename`), and diff text. |

## Round 22 (`impl-4-review-22.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P1 | Show every current target before asking for approval | Confirmed | Re-normalize permission request from the latest tracked tool state right before emitting `request.opened`, list every target path in `detail` (clearing single `filePath` when multiple targets or `"unknown"`), and explicitly mark unknown target sets in `detail`. |
| 2 | P2 | Complete ACP v2 turns when the idle update arrives | Confirmed | For `usesV2TurnState`, race `turnState.v2IdlePromise` against `promptRpc` rejection instead of blocking on `await promptRpc` first so pre-ack `state_update: idle` completes the turn and drains queued prompts immediately; also unblock `v2IdlePromise` on external finalization. |
| 3 | P2 | Keep aggregate patches out of individual file diffs | Confirmed | Split multi-file ACP v2 aggregate patches per file (`diff --git`, `---`/`+++`, `apply_patch`) in `extractToolCallContentAndDiffs` when cleanly attributable; otherwise leave per-file diffs empty and emit the aggregate patch once as a separate aggregate entry/item rather than attributing it to the first file. |

## Round 23 (`impl-4-review-23.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P1 | Reconfirm approvals when the target scope changes | Confirmed | Track each open approval's canonical `shownScopeKey` and `toolCallId`; when `tool_call`/`tool_call_update`/`tool_call_content_chunk` expands/changes the target scope (or defensively in `respondRequest` before sending a grant), invalidate the stale approval (`request.resolved`) and emit a fresh `request.opened` showing the updated target set without replying to the peer until the new card is confirmed. |
| 2 | P2 | Match multi-file patch updates by path, not array position | Confirmed | Key `buildCanonicalToolItems` (and single-diff `buildCanonicalToolItem`) previous-diff reuse and per-file item IDs by file `path` (`${itemId}:file:${encodeURIComponent(path)}`) rather than array index so reordered updates without patch text never swap diffs across files. |
| 3 | P2 | Keep Antigravity sessions resumable when saved effort is unavailable | Confirmed | Reuse `applyCompatibleResumedEffort` for Antigravity on resume (and tolerate non-abort setter rejection on resume across agents) so an unavailable saved effort never blocks reopening the session. |
| 4 | P2 | Resolve pending requests when their ACP turn ends | Confirmed | Add optional `turnId` filter to `cancelPendingRequests` and invoke it in `finalizeActiveTurn` before emitting `turn.completed`, cancelling and emitting `request.resolved` for any still-open requests belonging to the finishing turn. |

## Round 24 (`impl-4-review-24.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P2 | Reconcile the initial edit item when a patch expands | Confirmed | In `buildCanonicalToolItems`, when expanding from a single placeholder edit item (`id === itemId`) whose placeholder path is not among the newly reported diff paths, reuse `itemId` for the first concrete file entry (without inheriting unrelated diff text) so the initial running entry is replaced in place rather than orphaned. |
| 2 | P2 | Preserve Kimi's approval policy across Plan mode | Confirmed | Keep `currentPermissionMode` as the session's non-plan approval policy while in Plan mode (using `approvalPolicyMode = "manual"` only while planning) and restore `approvalPolicyMode = permissionModeToApprovalPolicy(restoredPolicyMode)` in `exitKimiPlanModeIfActive` (and handle resumed-in-Plan sessions identically). |
| 3 | P2 | Match Kimi slash parsing when restoring first-prompt context | Confirmed | Extract shared `parseKimiSlashCommand` and `KIMI_LOCAL_BUILTIN_COMMANDS` into `acp-protocol.ts` and reuse them in both `acp-driver.ts` and `session-lifecycle.ts` so `/ help` is classified identically on dispatch and resume. |
| 4 | P3 | Keep cumulative usage when the final usage write is missing | Confirmed | Track `lastSessionUsage` plus trailing uncheckpointed `pendingTurnUsage` in `extractLastSdkSessionUsage`, reconciling trailing `turn.completed` tokens/cost onto `lastSessionUsage` instead of overwriting it. |

## Round 25 (`impl-4-review-25.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P1 | Require both endpoints before auto-approving a move | Confirmed | Extend `extractAcpToolCallPaths` in `workspace-guard.ts` to accept `kind` and fail closed (`"unknown"`) for `move` tool calls unless both source and destination endpoints are explicitly present (v2 `move` diff or `rawInput` source+destination keys), and merge `trackedToolCall` fields in `normalizePermissionRequest`. |
| 2 | P2 | Keep manual approvals when resuming Antigravity in Plan mode | Confirmed | Enforce `approvalPolicyMode = "manual"` during Antigravity startup whenever `startupMode === "plan"` or resumed `currentMode === "plan"`, while preserving `currentPermissionMode` so exiting Plan restores the user's pre-Plan policy. |
| 3 | P2 | List every target explicitly on multi-file approvals | Confirmed | Replace substring `.includes(entry)` check in `normalizePermissionRequest` with exact-match deduplication (`baseDetail.trim() === targetPathsDetail.trim()`) so substring filenames like `notes.md` vs `notes.md.bak` never suppress the explicit target list. |
| 4 | P2 | Keep ACP v2 resume sync from completing the next prompt | Disputed (Already triaged in Round 20) | An unmarked bare `state_update: idle` arriving after `session/prompt` dispatch and before `session/prompt` ack is wire-identical to a genuine pre-ack bare `state_update: idle` after a silent resume (which Round 20 explicitly confirmed must complete per `04-driver-acp.md` L42 and `t3code/packages/effect-acp/src/client.ts:833-850`). Marked replays (`_meta.isReplay: true`) and pre-prompt `idle` (`activeTurn === null`) remain suppressed. |
| 5 | P2 | Reconcile existing file cards when a tool reports fewer diffs | Confirmed | In `buildCanonicalToolItems`, match single-file updates against existing `previousItems` by path to reuse the existing file ID, and settle any displaced running items in `acp-driver.ts` when an update shrinks `diffs` or reaches terminal status. |
| 6 | P3 | Preserve cumulative usage when compacting uncheckpointed turns | Confirmed | Track `discardedSessionUsage` plus uncheckpointed `discardedPendingTurnUsage` in `TaskStore.compactSdkLogBuffer` and reconcile them into the pinned `session.usage` record instead of overwriting prior totals on `turn.completed`. |

## Round 26 (`impl-4-review-26.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P1 | Restore Antigravity's saved approval policy on resume | Confirmed | Only derive Antigravity `approvalPolicyMode`/`currentPermissionMode` from `startupMode` when `ctx.resumeConfig?.permissionMode` was not saved (except enforcing `"manual"` while in `"plan"` mode), so resuming `mode: "auto"` + `permissionMode: "manual"` preserves Manual confirmation. |
| 2 | P1 | Refresh open approvals when new target paths become known | Confirmed | Include `normalized.detail` (which carries all known locations alongside the unknown-targets warning) in `buildApprovalScopeKey` so newly streamed known paths invalidate and refresh an open approval even while `changedPaths` remains `"unknown"`. |
| 3 | P2 | Keep Kimi out of Plan mode after model or effort changes | Confirmed | On `exitKimiPlanModeIfActive`, set `kimiExitedPlanPendingSync`, queue `applyConfigSetter("mode", "default")` on `setConfigQueue`, and ignore stale peer `"plan"` mode echoes in `syncConfigFromOptions` / `current_mode_update` until the peer confirms non-plan or the user explicitly re-enters Plan mode. |

## Round 27 (`impl-4-review-27.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P2 | Persist config changes that succeed before a later setter fails | Confirmed | Emit `session.config` in a `finally` block inside `setConfig` whenever `changed` is `true`, so partial updates (such as approval policy or mode changes) are persisted even if a subsequent option setter rejects. |
| 2 | P2 | Preserve Antigravity `dangerouslySkipPermissions` over default launch mode | Confirmed | Guard Antigravity's `startupMode` policy derivation with `!hasLaunchBypass` (`!ctx.resumeNativeSessionId && opts?.dangerouslySkipPermissions === true`) so launching with `dangerouslySkipPermissions: true` and default `mode: "manual"` preserves `"bypass"` policy instead of silently resetting it to Manual. |

## Round 28 (`impl-4-review-28.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P2 | Keep Antigravity approvals manual while Plan mode is active | Confirmed | In `setConfig`'s `permissionMode` branch, keep `approvalPolicyMode = "manual"` whenever `currentMode === "plan"` while still recording `currentPermissionMode` for when Plan exits. |
| 2 | P2 | Do not save a Kimi approval policy after its setter fails | Confirmed | Roll back tentative `logicalGuardedMode`/`kimiExitedPlanPendingSync` in `applyModePatch` if `applyConfigSetter("mode", ...)` throws, and commit Kimi's `currentPermissionMode` only after `applyModePatch` succeeds. |
| 3 | P2 | Publish Antigravity's model if the effort setter fails | Confirmed | Add `onPartialApply` hook to `applyConfigSetter` so a combined Antigravity `model-effort` switch marks `changed = true` once `baseModel` succeeds, allowing `setConfig`'s `finally` block to publish the new model even if the subsequent `effort` setter rejects. |

## Round 29 (`impl-4-review-29.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P1 | Refresh approval cards when diffs reveal new targets | Confirmed | Collect known paths from `locations`, `diffs`, and `rawInput` in `normalizePermissionRequest` (`acp-protocol.ts`) so newly streamed diff/rawInput targets appear in `detail` (and update `buildApprovalScopeKey`) even while `changedPaths` remains `"unknown"`. |
| 2 | P2 | Restore Antigravity's approval policy when the peer exits Plan | Confirmed | Add `reconcilePeerModeTransition` in `acp-driver.ts` used by both `syncConfigFromOptions` and `current_mode_update` so peer-driven `plan` -> `default` transitions restore `approvalPolicyMode` and `currentMode` from `currentPermissionMode`, and peer-driven `default` -> `plan` transitions enforce Manual while preserving `currentPermissionMode`. |
| 3 | P2 | Retry Taskflow context after a failed first prompt on resume | Confirmed | Track `turnStatusById` and `agentEvidenceTurnIds` in `hasPriorNonSlashUserPrompt` (`session-lifecycle.ts`) so `status === "failed"` turns are never treated as accepted even if reasoning/items streamed before failure, matching the live driver's rule. |

## Round 30 (`impl-4-review-30.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P1 | Refresh move approvals when the source path becomes known | Confirmed | Preserve `oldPath` (and `sourcePath`/`from`/`source` for `move`/`copy`) on `AcpNormalizedToolDiff` and include `diff.oldPath` in `addKnownToolPaths` inside `normalizePermissionRequest`, so newly disclosed source paths update `detail`/`buildApprovalScopeKey` and refresh the open approval card. |
| 2 | P2 | Ignore replayed ACP mode changes after startup | Confirmed | Short-circuit any `isReplay` `session/update` notification once `started === true` in `handleSessionUpdateNotification` so delayed historical replays never overwrite live mode or config state. |
| 3 | P2 | Keep resumed approvals manual when policy history is missing | Confirmed | On resume (`ctx.resumeNativeSessionId`), fail closed to `"manual"` across OpenCode, Kimi, and Antigravity whenever `resumeConfig` has no verified `permissionMode` or `mode` rather than falling back to initial Auto/YOLO `agentOptions`. |

## Round 31 (`impl-4-review-31.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P1 | Force interactive mode when Antigravity resumes without saved mode | Confirmed | When Antigravity starts/resumes without `startupMode` and the peer reports a non-default, non-plan native mode (e.g. `auto`/`accept-edits`), reset the peer to interactive `"default"` via `applyConfigSetter("mode", "default")` before publishing the session. |
| 2 | P1 | Refresh shell approvals when the actual command arrives | Confirmed | Split `extractExplicitCommandFromRawInput` from the title fallback in `acp-protocol.ts` and prefer explicit `rawInput` command fields on `trackedToolCall`/`parsedToolCall` over title-derived fallback strings so late-arriving commands refresh the open approval card. |
| 3 | P2 | Honor an explicit switch from Plan to Manual | Confirmed | Gate peer-driven Plan exit restoration in `reconcilePeerModeTransition` on `logicalGuardedMode === "plan"`, and set `currentMode = "default"` / `logicalGuardedMode = "default"` on explicit `manual`/`default` transitions in `applyModePatch`. |
| 4 | P2 | Keep Antigravity resumable when the mode setter rejects Plan | Confirmed | Fall back to `session/set_mode` in `applyConfigSetter` when `configOptions[mode].options` omits a mode listed in `sessionModes.availableModes` (matching real Antigravity 1.5.30), and on resume fall back to interactive `"default"` with Manual approvals if setting `"plan"` still rejects. |

## Round 32 (`impl-4-review-32.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P1 | Persist Manual approvals after an Antigravity Plan fallback | Confirmed | Set `currentPermissionMode = "manual"` alongside `approvalPolicyMode = "manual"` when Antigravity's Plan resume fallback resets to `"default"` so subsequent resumes do not re-enable Auto. |
| 2 | P2 | Restore Kimi context based on whether it was actually sent | Confirmed | Persist `options.taskflowContextDelivered` (boolean) on Kimi `session.config` (and preserve it in `TaskStore.compactSdkLogBuffer`), emit `session.config` when `<taskflow-context>` delivery completes, and prefer that explicit persisted flag in `hasPriorNonSlashUserPrompt` instead of inferring delivery from non-built-in slash command names. |

## Round 33 (`impl-4-review-33.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P1 | Preserve Antigravity Plan mode through effort changes | Confirmed | In `syncConfigFromOptions`, when `modeOpt` cannot represent `"plan"` while `sessionModes.currentModeId === "plan"`, keep `rawMode = "plan"` instead of letting `modeOpt.currentValue === "default"` exit Plan; also synchronize `sessionModes.currentModeId = "default"` when explicitly leaving Plan. |
| 2 | P2 | Restore OpenCode's selected policy when leaving Plan | Confirmed | Handle `opencode` `plan` <-> `build` transitions in both `applyModePatch` and `reconcilePeerModeTransition` (and enforce Manual if OpenCode starts/resumes in Plan) so switching back to `build` restores `permissionModeToApprovalPolicy(currentPermissionMode)`. |
| 3 | P2 | Preserve ACP search results in the transcript | Confirmed | Parse structured `path:line[:col]:preview`, `path:preview`, and file-list matches into `SdkFileSearchItem.matches` / `totalMatches` (plus `locations` fallback), and preserve unparseable raw search output on `SdkToolCallItem.output` so no search results are dropped. |

## Round 34 (`impl-4-review-34.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P1 | Show the command from the current approval request | Confirmed | Track monotonic `revision` on `TrackedToolItem` and add `preferTrackedCommand?: boolean` to `normalizePermissionRequest`: prefer the current request's explicit `rawInput` command when opening the approval, and prefer `trackedToolCall`'s command only when a subsequent `tool_call_update` increments `revision`. |
| 2 | P2 | Upsert the tool card when streamed search output changes its kind | Confirmed | Check `prevKind === canonicalItem.kind && canonicalItems.length === 1` before emitting `item.delta` in `tool_call_content_chunk` so a `file_search` -> `tool_call` fallback emits a full `item.upsert` carrying the raw output. |
| 3 | P2 | Mark withdrawn ACP plans as no longer proposed | Confirmed | Track published Markdown `proposed_plan` items by `planId` and emit a terminal `item.upsert` with `status: "rejected"` when `plan_removed` arrives. |

## Round 35 (`impl-4-review-35.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P1 | Keep the current command on status-only approval refreshes | Confirmed | Replace generic `revision` on `TrackedToolItem` with `commandRevision`, incremented only when a `tool_call`/`tool_call_update` actually supplies a new command so status-only updates never revert a request's newer command to an older tracked command. |
| 2 | P2 | Keep displaced file cards tracked across streamed chunks | Confirmed | Preserve displaced still-running items from `existing.canonicalItems` inside `tool_call_content_chunk` (matching `tool_call_update`) so turn finalization settles every displaced card. |
| 3 | P2 | Process ACP plan withdrawals while the session is idle | Confirmed | Handle `plan` (`removed: true`) before the `if (!turn || turn.settled) return` guard in `handleSessionUpdateNotification` using session-level `publishedProposedPlans`. |

## Round 36 (`impl-4-review-36.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P1 | Keep the approval command when only the tool title changes | Confirmed | Export `extractExplicitCommandFromRawInput` from `acp-protocol.ts` and advance `commandRevision` in `acp-driver.ts` only when `update.toolCall.rawInput` actually supplies a new explicit command (not on title-only updates). |
| 2 | P1 | Refresh ACP v2 approvals when the command changes | Confirmed | In `normalizePermissionRequest`, treat `subject.command` as part of `requestExplicitCmd` so opening an ACP v2 approval shows `subject.command` while a later explicit command update (`preferTrackedCommand: true`) overrides it and refreshes the approval card. |
| 3 | P2 | Settle the proposed plan when its review is cancelled | Confirmed | Emit `proposed_plan` with `status: "rejected"` whenever a pending approval or user_input carrying `proposedPlan` is cancelled in `cancelPendingRequests` or `$/cancel_request`. |

## Round 37 (`impl-4-review-37.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P2 | Avoid persisting a full search snapshot for every ACP chunk | Confirmed | Defer structured `file_search` chunk upserts (`hasDeferredUpsert = true`) in `tool_call_content_chunk` while the tool is still running, flushing once on `tool_call_update` or `finalizeActiveTurn` so streamed searches remain O(N) instead of O(N^2) in JSONL size. |
| 2 | P2 | Let ACP v2 OpenCode sessions return to Default from Plan | Confirmed | Allow `"default"` alongside `"plan"` on ACP v2 OpenCode peers that advertise `default` without `build` (in `applyModePatch`, `reconcilePeerModeTransition`, and startup resume), restoring `approvalPolicyMode` from `currentPermissionMode` when returning from Plan. |

## Round 38 (`impl-4-review-38.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P2 | Coalesce mixed-format ACP search output | Confirmed | Drop the `canonicalItems.length === 1` gate on `file_search` chunk coalescing in `tool_call_content_chunk` so mixed-format searches (heading + structured matches producing both `file_search` and companion `tool_call` cards) also flush once at completion instead of O(N^2) per chunk. |
| 2 | P2 | Clear Antigravity's cached Plan mode after falling back | Confirmed | Update `sessionModes.currentModeId = "default"` whenever Antigravity falls back to or resets to interactive `"default"` during startup so subsequent effort changes never misread stale legacy `"plan"`. |
| 3 | P3 | Preserve numeric prefixes in ACP search previews | Confirmed | Parse `path:line:preview` directly in `parseAcpSearchOutput` without guessing an ambiguous `column` field so previews starting with digits and colons (e.g. `12:34:56 Service started`) are preserved verbatim. |

## Round 39 (`impl-4-review-39.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P2 | Restore saved Default mode when ACP v2 resumes in Plan | Confirmed | Detect `supportsV2Default` from the advertised mode catalog (not only `currentMode === "default"`) in OpenCode startup so resuming a saved `"default"` mode from a peer currently in `"plan"` switches to `"default"` and restores the saved approval policy. |
| 2 | P2 | Stop reparsing all accumulated search output on every chunk | Confirmed | Buffer subsequent search text chunks in `TrackedToolItem.pendingSearchChunks` in O(1) without calling `buildCanonicalToolItems` per chunk, then join and parse once on `tool_call_update` or `finalizeActiveTurn` so large streamed searches stay strictly O(N). |

## Round 40 (`impl-4-review-40.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P1 | Refresh approvals when the reported command changes | Confirmed | Advance `commandRevision` on every `tool_call`/`tool_call_update` carrying an explicit `rawInput` command (`explicitUpdateCmd !== undefined`) so repeating an earlier command after a different request command still triggers comparison against the displayed approval scope. |
| 2 | P2 | Clear Antigravity's cached Plan mode when restoring Auto | Confirmed | Synchronize `sessionModes.currentModeId` with `mapGuardedModeToAcp("antigravity", startupMode)` after Antigravity's startup mode setter succeeds so a subsequent effort change never reads stale legacy `"plan"`. |
| 3 | P2 | Keep large structured search results retrievable | Confirmed | When structured `file_search.matches` exceeds `SdkSessionManager`'s 200-match preview cap and `toolCall.outputText` is present, emit the companion pageable `SdkToolCallItem` (`${itemId}:output`) so every match beyond 200 remains retrievable via `getItemDetail`. |

## Round 41 (`impl-4-review-41.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P1 | Preserve the latest explicit command on approval cards | Confirmed | Track `explicitCommand` on `AcpNormalizedToolCall` separately from `rawInput`, preserve `explicitCommand` across command-less updates in `mergeAcpToolCall`, and prefer `trackedToolCall.explicitCommand` in `normalizePermissionRequest` so a later non-command `rawInput` update never reverts an approval card to an earlier request command. |
| 2 | P2 | Reject OpenCode mode changes the peer cannot apply | Confirmed | Check `applied` from `applyConfigSetter("mode", ...)` in `applyModePatch` and reject unsupported mode transitions (OpenCode whenever `!applied`; Antigravity/Kimi when entering or leaving `"plan"` with `!applied`) rather than mutating and emitting `session.config` without an RPC. |
| 3 | P2 | Keep ACP search results retrievable after preview truncation | Confirmed | Emit the companion pageable `SdkToolCallItem` (`${itemId}:output`) whenever `searchPreviewMayTruncate` detects >200 matches, >1024 JSON-byte `path` or `preview`, or >`SDK_MAX_LIVE_EVENT_BYTES` item bytes, synthesizing a newline-separated path list for location-only results without `outputText`. |

## Round 42 (`impl-4-review-42.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P2 | Restore Antigravity's saved approval policy after leaving Plan | Confirmed | After Antigravity's startup mode setter succeeds in switching out of native Plan to `"default"`, restore `approvalPolicyMode` from `currentPermissionMode` (or `hasLaunchBypass` / `startupMode`) so saved Auto/YOLO policies take effect rather than remaining stuck on Manual. |
| 2 | P2 | Keep search matches retrievable when a snapshot runs out of space | Confirmed | Support `field: "output"` on `file_search` items directly in `SdkSessionManager.getItemDetail` (via shared `formatFileSearchMatchesOutput`) so clients can always page the complete untruncated match list regardless of reconnect snapshot or history page byte budgets. |
| 3 | P2 | Restore ACP plan tracking when resuming a session | Confirmed | Extract open (`status: "proposed"`) `proposed_plan` items (including split markdown deltas) via `extractOpenSdkProposedPlans` in `session-lifecycle.ts`, pass them on `SdkDriverStartContext.resumeProposedPlans`, and seed `publishedProposedPlans` in `AcpDriver` so post-resume `plan_removed` notifications update the existing card in place to `"rejected"`. |

## Round 43 (`impl-4-review-43.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P2 | Settle search output cards displaced during turn finalization | Confirmed | When `finalizeActiveTurn` flushes `pendingSearchChunks` and rebuilds `canonicalItems`, preserve any previously published `running` cards missing from `rebuilt` (such as a companion `:output` card from an earlier partial chunk) so the finalization loop settles them to `finalToolStatus`. |
| 2 | P3 | Publish recovered usage when an ACP session resumes | Confirmed | Emit `session.usage` in `AcpDriver.start` whenever `sessionUsage` is populated (e.g. reconstructed from `ctx.resumeUsage`) so the initial resume snapshot reflects recovered cumulative tokens and cost before the next turn runs. |

## Round 44 (`impl-4-review-44.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P2 | Decode Antigravity's streamed turn usage | Confirmed | Decode `_meta.antigravity.turnUsage` as per-turn `turnUsage` on `usage_update` in `acp-protocol.ts`, keep it in `activeTurn.usage` in `acp-driver.ts` (so force-stopped turns retain reported counters), and emit live `session.usage` as prior cumulative plus active turn totals without double-counting on turn completion. |
| 2 | P2 | Retire the previous proposal when an ACP plan is revised | Confirmed | When a later turn publishes a new card for an existing `planId` (either revised markdown or `todo_list` entries), emit `status: "rejected"` on the superseded `proposed_plan` card so no withdrawn proposal remains actionable in the transcript. |

## Round 45 (`impl-4-review-45.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P1 | Verify every patch target before workspace auto-approval | Confirmed | Parse `rawInput.patchText` / `patch` / `diff` targets (`apply_patch` `Add/Delete/Update File` + `Move to`, git/unified `diff --git` / `rename`/`copy` / `---`/`+++`) in `extractAcpToolCallPaths` in `workspace-guard.ts` and fail closed to `"unknown"` on unparseable or incomplete patches so workspace auto-approval checks every affected file. |
| 2 | P2 | Avoid double-counting streamed usage on resume | Confirmed | Track active turns (`turn.started` / `turn.completed`) in both `extractLastSdkSessionUsage` (`session-lifecycle.ts`) and `TaskStore.compactSdkLogBuffer` (`task-store.ts`) so mid-turn live `session.usage` snapshots are kept separate from settled post-turn checkpoints and never double-counted with an uncheckpointed `turn.completed`. |

## Round 46 (`impl-4-review-46.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P2 | Match patch operations to the exact workspace path | Confirmed | Match `diffPath` against exact workspace-relative keys when `workspaceRoot` is known (threaded from `AcpDriver` `ctx.cwd` through `normalizeSessionUpdate` / `mergeAcpToolCall` / `resolveDiffOperationsFromRawInput`) and fall back to longest-suffix matching when `workspaceRoot` is absent so `index.ts` delete never overrides `src/index.ts` edit. |
| 2 | P2 | Preserve ACP tool output for detail paging | Confirmed | Remove the 4M-character `MAX_CONTENT_TEXT_LENGTH` slice from `extractContentBlockText` in `acp-protocol.ts` so full tool output reaches `SdkSessionManager` intact for `getItemDetail` paging while `SdkSessionManager` enforces preview and persistence budgets. |
| 3 | P2 | Preserve the distinction between live and settled usage | Confirmed | In `TaskStore.compactSdkLogBuffer`, emit settled pre-turn `session.usage` BEFORE pinned active `turn.started` checkpoints and emit mid-turn live `session.usage` AFTER `turn.started` so mid-turn compaction followed by `turn.completed` (without post-turn `session.usage`) never double-counts the active turn. |

## Round 47 (`impl-4-review-47.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P1 | Verify targets in ACP diff patches before auto-approving edits | Confirmed | Inspect `entry.patch` (string or `{ content: string }`) on every `content` `diff` entry in `extractAcpToolCallPaths` (`workspace-guard.ts`) via `parsePatchTargets` so targets missing from `changes[]` are verified and unparseable patches fail closed to `"unknown"`. |
| 2 | P2 | Index turn completions once per log compaction | Confirmed | Removed the per-dropped-line O(N) `activeTurnCompletesInTail` scan from `TaskStore.compactSdkLogBuffer` (now unnecessary because settled usage is emitted before `turn.started` and live usage after it), keeping compaction strictly O(N). |
| 3 | P3 | Retain live cost checkpoints when a completed turn survives compaction | Confirmed | Always emit the pinned live `session.usage` checkpoint after its pinned `turn.started` inside `TaskStore.compactSdkLogBuffer` so `extractLastSdkSessionUsage` preserves live cumulative cost when a token-only `turn.completed` survives in the tail without double-counting tokens. |
| 4 | P3 | Report edits to empty files as edits, not creations | Confirmed | Infer `operation: oldText === undefined ? "create" : "edit"` on ACP v1 diffs in `acp-protocol.ts` so `oldText: ""` on an existing empty file is reported as `"edit"` while explicit `*** Add File:` patches still resolve to `"create"`. |

## Round 48 (`impl-4-review-48.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P2 | Close interrupted turns in persisted usage history on resume | Confirmed | Persist `turn.completed` (`status: "interrupted"`) on publish in `SdkSessionManager.registerLiveSession` for any turn left running before a crash, and also close stale active turns on a subsequent `turn.started` (promoting prior live usage to settled) in `extractLastSdkSessionUsage` (`session-lifecycle.ts`) and `TaskStore.compactSdkLogBuffer` (`task-store.ts`). |
| 2 | P2 | Report when ACP cannot apply the requested effort | Confirmed | Reject `setConfig` in `acp-driver.ts` whenever an explicit `model`, `effort`, or custom `options` setter returns `false` (no advertised option/setter), while `finally` still emits `session.config` for any earlier field in the patch that succeeded. |

## Round 49 (`impl-4-review-49.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P1 | Require the actual command before enabling shell approval | Confirmed | Expose `hasExplicitCommand` on `AcpNormalizedPermissionRequest`, include it in `buildApprovalScopeKey`, restrict `requestKind === "command" && !hasExplicitCommand` cards to deny-only (`options: ["deny"]`) while rejecting allow decisions in `respondRequest`, and unlock the full options when the actual command update arrives and refreshes the card. |
| 2 | P2 | Separate ACP resume state sync from foreground turn completion | Disputed | Already settled in Round 20 and Round 25 #4: an unmarked bare `state_update: idle` arriving after `session/prompt` dispatch and before `session/prompt` ack is wire-identical to a genuine pre-ack bare `idle` after a silent resume. Matching `t3code/packages/effect-acp/src/client.ts:833-850` and `04-driver-acp.md` L42, `_meta.isReplay` and pre-prompt (`activeTurn === null`) updates are suppressed while any non-replay `idle` during an armed foreground turn completes it. |
| 3 | P2 | Preserve turn order when compacting usage checkpoints | Confirmed | Emit historical `turnCheckpoints` (paired with usage-stripped `turn.completed` records when those turns already completed in the discarded prefix) BEFORE `pinnedStateLines` in `TaskStore.compactSdkLogBuffer` and keep only `itemCheckpoints` in `itemPrefixLines`, so no `turn.started` ever appears after active live usage. |
| 4 | P2 | Keep full search detail available after session resume | Confirmed | Split oversized >4 MiB `file_search` upserts in `SdkSessionManager.splitOversizedUpsertForPersist` into a bounded preview `item.upsert` plus `<= 1 MiB` `item.delta` (`field: "output"`) records, hydrate them into `fileSearchFullOutputByItemId` on resume, and serve that full output from `getItemDetail(sessionId, searchId, "output")`. |

## Round 50 (`impl-4-review-50.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P1 | Preserve argument boundaries in ACP command approvals | Confirmed | Format command argument arrays (and `command` + `args[]`) using POSIX single-quoting (`formatCommandArgv`) in `acp-protocol.ts` so spaces, quotes, and empty arguments are unambiguously preserved both on the approval card and in `buildApprovalScopeKey`. |
| 2 | P2 | Reject live sandbox changes that ACP cannot apply | Confirmed | Reject live `setConfig({ sandbox })` changes (and direct `approvalPolicy` patches) in `acp-driver.ts` with a clear error instructing the caller to relaunch the session with the desired sandbox setting rather than silently acknowledging an inactive change. |
| 3 | P2 | Clear task-list plans when ACP withdraws them | Confirmed | Track both `proposed_plan` and `todo_list` plans in `publishedPlans` (and restore open `todo_list` plans on resume in `extractOpenSdkProposedPlans`) so `plan_removed` (or cross-turn plan replacement) clears withdrawn checklist items in place (`items: []`). |

## Round 51 (`impl-4-review-51.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P2 | Preserve complete search detail through log compaction | Confirmed | Emit the companion `${itemId}:output` item in `acp-driver.ts` ONLY when `parsed.unparsedOutput !== undefined` (mixed-format output), avoiding duplicate persistence of structured search matches now that `SdkSessionManager` splits >4 MiB `file_search` items and serves `getItemDetail(sessionId, searchId, "output")` directly. |
| 2 | P2 | Match patch operations by resolved path when the workspace is known | Confirmed | Resolve both `diffPath` and relative patch headers against `workspaceRoot` in `lookupPatchOperation` (`acp-protocol.ts`) and skip suffix fallback whenever `workspaceRoot` is known so sibling paths like `../shared/index.ts` never inherit root `index.ts`'s operation. |
| 3 | P3 | Reject unknown options in ACP multi-select answers | Confirmed | Reject the entire multi-choice submission in `acp-elicitation.ts` whenever any submitted choice is not in `field.values` instead of silently filtering out unknown entries. |
| 4 | P3 | Count Unicode characters in ACP form length checks | Confirmed | Measure `minLength` and `maxLength` in Unicode code points (`Array.from(str).length`) rather than UTF-16 code units in `acp-elicitation.ts`. |

## Round 52 (`impl-4-review-52.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P2 | Show the working directory on ACP shell approvals | Confirmed | Extract `cwd` from `rawInput` (`cwd`/`Cwd`/`workdir`/`workingDirectory`/`working_directory`/`directory`/`dir`) and ACP v2 `subject`, track `cwd` and `cwdRevision` across updates, display `Working directory: <cwd>` on shell approval details, and include `cwd` in `buildApprovalScopeKey` so directory-only updates refresh open approvals. |
| 2 | P2 | Parse OpenCode's grouped grep matches | Confirmed | Parse OpenCode's grouped grep format (`Found N matches`, `path:` headers, and `Line N: preview` entries) in `parseAcpSearchOutput` (`acp-driver.ts`) and reject trailing `:` in plain-path fallback so structured match counts, paths, and line numbers are exact. |

## Round 53 (`impl-4-review-53.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P2 | Honor Antigravity effort suffixes when setting a model | Confirmed | When Antigravity splits a combined model+effort ID (`gemini-4-neon-xhigh`) and `thought_level` omits that effort, fall back to advertised legacy `session/set_model` (updating `currentModel` and `currentEffort`), or throw an explicit error when neither setter advertises the requested effort. |
| 2 | P2 | Preserve paths with spaces in structured OpenCode glob results | Confirmed | Accept rooted/absolute paths and file-extension-bearing relative paths containing spaces (e.g. `/Users/alice/My Documents/project notes.md`) in `parseAcpSearchOutput` (`acp-driver.ts`) while continuing to reject prose lines. |
| 3 | P2 | Render actual changes from ACP before-and-after file snapshots | Confirmed | Compute minimal unified diff hunks (common prefix/suffix trimming + Myers diff with 3-line context) in `buildUnifiedDiffFromSnapshots` (`acp-driver.ts`) so `oldText`/`newText` file diffs show only the actual edits rather than dumping both full files. |

## Round 54 (`impl-4-review-54.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P2 | Restore Antigravity effort through the legacy model setter | Confirmed | Added legacy combined-model fallback (`session/set_model` for `${baseModel}-${effort}`) to `applyConfigSetter("effort", ...)` and `applyCompatibleResumedEffort` in `acp-driver.ts` so resuming (or updating) Antigravity with an effort like `xhigh` absent from `thought_level` restores it via `gemini-4-neon-xhigh`. |
| 2 | P2 | Preserve final-newline changes in ACP file diffs | Confirmed | Track `noNewline` per `SnapshotLine` in `splitSnapshotLines` / `snapshotLinesEqual` / `buildUnifiedDiffFromSnapshots` (`acp-driver.ts`) and emit `\ No newline at end of file` markers so trailing-newline-only edits render as proper unified hunks. |
| 3 | P3 | Include spaced root-level filenames in structured glob results | Confirmed | Dropped the directory-separator requirement from `isSpacedRelativePath` (while still rejecting prose sentences and punctuation) in `parseAcpSearchOutput` (`acp-driver.ts`) so root-level spaced filenames like `project notes.md` parse cleanly. |

## Round 55 (`impl-4-review-55.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P2 | Preserve manual approvals after clearing Antigravity's policy | Confirmed | Normalize empty `payload.permissionMode` to explicit `"manual"` in `acp-driver.ts` so clearing the policy persists `permissionMode: "manual"` rather than `""` and never reverts to `mode: "auto"` on resume. |
| 2 | P2 | Keep completed ACP checklists in transcript history | Confirmed | Scope ACP v1 synthetic `"legacy"` checklists strictly per turn (never tracking `"legacy"` in cross-turn `publishedPlans` or `extractOpenSdkProposedPlans`) so later turns' checklists do not wipe earlier turns' completed checklist history. |

## Round 56 (`impl-4-review-56.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P2 | Bound synchronous diff work across an ACP update | Confirmed | Added a shared per-update `SnapshotDiffBudget` (`MAX_MYERS_WORK_BUDGET_PER_UPDATE = 250_000`) threaded through `buildCanonicalToolItems` / `formatDiffText` / `formatSingleDiffText` / `buildUnifiedDiffFromSnapshots` / `computeMyersDiffOps` in `acp-driver.ts`, trimmed Myers trace copies to active diagonals `[-(d-1), +(d-1)]`, fell back to linear prefix/suffix delete+insert when exhausted, and cached formatted immutable diff entries in a `WeakMap`. |
| 2 | P2 | Report unapplied Antigravity launch effort | Confirmed | Reject new-session startup in `acp-driver.ts` when an explicitly requested Antigravity `opts.effort` (or launch `model` / `plan` mode) returns `applied === false` and does not match the peer's active setting, cleanly tearing down the child process instead of silently ignoring the requested option. |

## Round 57 (`impl-4-review-57.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P1 | Honor explicit denial before applying Kimi plan answers | Confirmed | Handle `payload.decision === "deny"` BEFORE reading `payload.answers` in the `user_input` branch of `respondRequest` (`acp-driver.ts`), matching the `elicitation` branch so canceling with a draft answer always rejects/cancels the plan. |
| 2 | P2 | Keep multi-file patches off single-file cards | Confirmed | Run `splitAggregatePatchByFile` (with `workspaceRoot`-resolved exact matching and strict absolute-vs-relative-only suffix fallback plus primary-destination matching in `extractCandidatesFromUnifiedSection`) for single-change v2 diffs too in `acp-protocol.ts`, keeping multi-file or unattributable patches off single-file cards and emitting them as separate aggregate patch items. |

## Round 58 (`impl-4-review-58.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P2 | Index ACP patch paths once per update | Confirmed | Build a `PatchChangeIndex` (`exactByPath`, plus `absSuffixIndex` and `relByPath` when `workspaceRoot` is absent) once per `splitAggregatePatchByFile` call in `acp-protocol.ts` (and pre-index `resolvedPatchOps` in `resolveDiffOperationsFromRawInput` + `seenLocations` `Set` in `normalizeToolCallPayload`), reducing 2,500-file patch normalization from ~1.4 s O(N^2) to linear O(N). |
| 2 | P2 | Preserve literal `a/` and `b/` directories in ACP change paths | Confirmed | Split `normalizeDeclaredChangePath` (never stripping `a/` or `b/`) from `normalizePatchHeaderPath(raw, stripGitPrefix)` in `acp-protocol.ts`, stripping at most one `a/` or `b/` prefix strictly on Git diff headers so literal `notes.txt`, `a/notes.txt`, and `b/notes.txt` remain distinct. |

## Round 59 (`impl-4-review-59.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P2 | Emit only changed file cards for streamed ACP diffs | Confirmed | Compare newly built canonical items against `prevItemsById` via `areSdkTurnItemsEqual` before emitting `item.upsert` in `tool_call_content_chunk` and `tool_call_update` (`acp-driver.ts`), and resolve operations only on incoming chunk diffs, cutting 1,000 streamed diff chunks from 500,501 upserts to 1,001 O(N) upserts. |
| 2 | P2 | Keep pathless aggregate patches off single-file cards | Confirmed | Render any single diff entry with `path === undefined && patch !== undefined` as an aggregate patch `tool_call` item in `buildCanonicalToolItem` / `buildCanonicalToolItems` (`acp-driver.ts`) instead of attributing its hunks to `locations[0]`. |

## Round 60 (`impl-4-review-60.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P2 | Avoid rebuilding all file cards for each streamed diff | Confirmed | Added an O(1)-per-chunk incremental diff update path on `TrackedToolItem` (`diffIndexByPath`, `fileCardIndexByPath`, `usedCardIds`, `aggregateCardCount`) in `acp-driver.ts` so streaming thousands of single-file diff chunks updates only the affected cards in linear time instead of rebuilding every card seen so far. |
| 2 | P2 | Preserve earlier hunks when ACP streams edits to the same file | Confirmed | Added `mergeStreamedDiffEntry` in `acp-driver.ts` so distinct patch blocks streamed for the same file path accumulate (`${existing.patch}\n${incoming.patch}`) rather than overwriting earlier hunks while still deduplicating identical or cumulative resends. |
| 3 | P2 | Publish tool updates that change only the arguments | Confirmed | Included `inputJson` (and all remaining optional fields: `additions`, `deletions`, `diffTruncated`, `outputTruncated`, `startLine`, `endLine`, `contentTruncated`) in `areSdkTurnItemsEqual` (`acp-driver.ts`) so argument-only `tool_call_update` payloads emit an upsert. |

## Round 61 (`impl-4-review-61.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P2 | Stream same-file patch additions without replaying the full diff | Confirmed | Returned `appendedPatchDelta` from `mergeStreamedDiffEntry` and emitted append-only `item.delta` (`field: "diff"`) events for same-file hunk additions in `acp-driver.ts`, keeping streamed diff volume O(total bytes) instead of quadratic full-diff upserts. |
| 2 | P2 | Reuse the patch operation index across streamed chunks | Confirmed | Exported `buildRawInputPatchOpIndex` from `acp-protocol.ts`, passed precomputed indexes into `resolveDiffOperationsFromRawInput`, and cached `{ rawInput, index }` on `TrackedToolItem` in `acp-driver.ts` so bulk streamed diffs with `rawInput.patchText` parse and index once per input revision. |
| 3 | P2 | Keep the aggregate patch card ID stable through completion | Confirmed | Preserved existing aggregate patch `tool_call` IDs (including base `itemId`) across `buildCanonicalToolItems` in `acp-driver.ts` when an edit starts with a pathless aggregate patch and later gains per-file diffs, eliminating duplicate completed aggregate cards. |

## Round 62 (`impl-4-review-62.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P2 | Preserve ACP permission option IDs verbatim | Confirmed | Validate `entry.optionId` as a non-empty string without trimming whitespace in `normalizePermissionRequest` (`acp-protocol.ts`) so distinct opaque option IDs never collapse and replies echo the exact wire value. |
| 2 | P2 | Coalesce approval refreshes during bulk diff streams | Confirmed | Coalesced `refreshPendingApprovalsForToolCall` in `acp-driver.ts` via microtask + 50 ms trailing throttle (cleared on cancel/resolve/close) while keeping synchronous stale-scope rejection in `respondRequest`, and bounded displayed approval target lists in `acp-protocol.ts` to 64 entries + remaining file count. |
| 3 | P2 | Reuse the aggregate patch card ID on completion | Confirmed | Reused the existing aggregate patch card's ID (or allocated `${itemId}:patch` rather than overwriting an existing `file_change` card at `itemId`) in `buildCanonicalToolItems` (`acp-driver.ts`) when a `tool_call_update` leaves a single pathless aggregate diff entry. |

## Round 63 (`impl-4-review-63.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P1 | Block approval when ACP hides affected files | Confirmed | Set `detailTruncated: true` on `AcpNormalizedPermissionRequest` (`acp-protocol.ts`) whenever target files are elided past the 64-file display cap, propagate `detailTruncated: true` + deny-only `options: ["deny"]` onto `SdkPendingApprovalRequest` (`acp-driver.ts`), and reject non-deny responses in `respondRequest` (matching `SdkSessionManager`'s display guard). |

## Round 64 (`impl-4-review-64.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P2 | Match ACP option IDs before display labels | Confirmed | Matched exact `optionId` first in `respondRequest` (`acp-driver.ts`) before falling back to `label` only when the label uniquely identifies one option (rejecting ambiguous labels). |
| 2 | P2 | Ignore hunk body lines when identifying patch files | Confirmed | Stopped header collection at the first hunk/binary marker (`@@ `, `@@`, `Binary files `) in `extractCandidatesFromUnifiedSection` and at the first hunk/body line in `apply_patch` `*** Move to:` parsing (`acp-protocol.ts`) so added `++ ...` body lines cannot spoof file headers. |

## Round 65 (`impl-4-review-65.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P1 | Preserve approval scope when the path verification limit is reached | Confirmed | Exported `ACP_RAW_INPUT_PATCH_KEYS` and `extractAcpPatchTextPaths` from `workspace-guard.ts` and collected patch-text targets in `normalizePermissionRequest` (`acp-protocol.ts`) so patches overflowing the 256-path verification cap still display bounded target previews (64 files + remaining count), set `detailTruncated: true`, and withhold approval (`options: ["deny"]`). |
| 2 | P2 | Apply or reject explicit ACP reasoning-effort resets | Confirmed | Handled explicit `effort: ""` (and `model: ""`) resets in `setConfig` (`acp-driver.ts`) by tracking `sessionDefaultModel` / `sessionDefaultEffort`, restoring an advertised `"default"` or session-default option (or Antigravity legacy base model), and rejecting when an active override cannot be reset. |

## Round 66 (`impl-4-review-66.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P2 | Count each file once in ACP approval previews | Confirmed | Deduplicated equivalent target paths in `normalizePermissionRequest` (`acp-protocol.ts`, resolving against `opts.workspaceRoot` when provided or collapsing unique absolute/relative suffix pairs otherwise, with `ctx.cwd` threaded from `acp-driver.ts`) before applying the 64-file display limit. |
| 2 | P2 | Preserve cumulative tokens in streamed ACP usage | Confirmed | Composed live mid-turn `session.usage` from `sumUsageTotals(cumulativeTurnUsage, activeTurn.usage)` for BOTH top-level `usage_update.usage` token counters and `turnUsage` in `acp-driver.ts` (without overwriting `sessionUsage` mid-turn), preserving cumulative totals live and across crash recovery. |
| 3 | P2 | Keep Antigravity effort resets across resume | Confirmed | Preserved explicit `effort: ""` clear sentinels through `TaskStore.compactSdkLogBuffer` (`task-store.ts`) and `extractLastSdkSessionConfig` (`session-lifecycle.ts`), and made `applyCompatibleResumedEffort` (`acp-driver.ts`) return early on `ctx.resumeConfig?.effort === ""` so cleared launch overrides are never re-applied on resume. |

## Round 67 (`impl-4-review-67.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P1 | Keep distinct symlink targets visible in ACP approvals | Confirmed | Tightened `deduplicateApprovalTargets` in `acp-protocol.ts` to never lexically collapse `..` segments (which can diverge through symlinks) and never guess absolute-vs-relative equivalence when `workspaceRoot` is absent, only deduplicating paths guaranteed to traverse the exact same directory entries. |
| 2 | P2 | Reuse ACP file cards across relative and absolute paths | Confirmed | Added symlink-safe `canonicalizeFileCardPathKey(filePath, workspaceRoot)` and threaded `ctx.cwd` through `buildCanonicalToolItems`, `buildCanonicalToolItem`, and streamed diff indexes in `acp-driver.ts` so relative streamed diffs and absolute completion paths reuse the same `file_change` cards and preserve their hunks. |

## Round 68 (`impl-4-review-68.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P2 | Preserve model and effort reset defaults across resume | Confirmed | Persisted `taskflowDefaultModel` and `taskflowDefaultEffort` in `session.config.options` (`acp-driver.ts`), preserved them across `TaskStore.compactSdkLogBuffer` (`task-store.ts`) and `extractLastSdkSessionConfig` (`session-lifecycle.ts`), and restored them on resume so `setConfig({ model: "" })` and `setConfig({ effort: "" })` continue working after resume. |
| 2 | P2 | Reuse file-change cards across Windows path formats | Confirmed | Extended `canonicalizeFileCardPathKey` (`acp-driver.ts`) and `deduplicateApprovalTargets` (`acp-protocol.ts`) to canonicalize Windows drive-letter/backslash paths against Windows workspace roots while still refusing to collapse `..` segments or POSIX backslashes. |

## Round 69 (`impl-4-review-69.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P1 | Keep distinct paths visible in ACP approval previews | Confirmed | Stopped trimming path whitespace and excluded Windows drive-rooted (`\foo`, `/foo`), drive-relative (`C:foo`), and UNC (`\\host\share`) paths from workspace-relative joining in `deduplicateApprovalTargets` (`acp-protocol.ts`) and `canonicalizeFileCardPathKey` (`acp-driver.ts`). |
| 2 | P2 | Preserve real file diffs when an ACP edit expands | Confirmed | Restricted `canReusePlaceholderId` (and single-diff card reuse) in `buildCanonicalToolItems` (`acp-driver.ts`) to genuine placeholders without reported diffs/outputs so previously reported `file_change` cards with real diffs are retained and settled rather than overwritten. |

## Round 70 (`impl-4-review-70.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P2 | Preserve whitespace in ACP diff paths | Confirmed | Added `asNonBlankVerbatimString` in `acp-protocol.ts` and used it for diff `path`/`oldPath`, `locations[].path`, `rawInput` path keys, and `normalizeDeclaredChangePath` so POSIX filenames differing only by leading or trailing whitespace stay distinct on their own `file_change` cards. |

## Round 71 (`impl-4-review-71.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P1 | Verify ACP patch targets without changing filenames | Confirmed | Stopped trimming patch header paths in `workspace-guard.ts` (`stripUnifiedDiffTimestamp`, `addTarget`, `rename`/`copy`, and single-space `apply_patch` `: ` delimiter) so POSIX filenames with leading/trailing whitespace are verified verbatim. |
| 2 | P1 | Keep multi-option tool requests behind approval checks | Confirmed | Tightened `isQuestionPrompt` in `normalizePermissionRequest` (`acp-protocol.ts`) so `execute`/`edit`/`delete`/`move`/`read` (and non-question/non-plan) tool requests offering multiple `allow_once` options stay in the guarded approval flow instead of routing to `user_input`. |
| 3 | P2 | Preserve filename whitespace when assigning ACP diff hunks | Confirmed | Stopped trimming before `\t` in `normalizePatchHeaderPath`, `isDevNullHeader`, `normalizePatchPathKey`, and `apply_patch` header regexes in `acp-protocol.ts` so multi-file unified diffs editing `report.md` and `report.md ` attribute each hunk to its exact file card. |

## Round 72 (`impl-4-review-72.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P2 | Preserve the exact working directory in ACP shell approvals | Confirmed | Switched `extractCwdFromObject` in `acp-protocol.ts` to `asNonBlankVerbatimString` so POSIX working directories differing only by whitespace stay verbatim in shell approval details and scope comparison. |
| 2 | P2 | Report ACP file copies without implying the source moved | Confirmed | Mapped ACP v2 `copy` changes to `"create"` in `extractToolCallContentAndDiffs` and tracked structured v2 operations in `explicitDiffOperations` (`WeakSet`) so `resolveDiffOperationsFromRawInput` never overwrites explicit `copy` operations to `"rename"` under an enclosing `move` tool kind. |
| 3 | P3 | Accept OpenCode prompts that start with a root-level path | Confirmed | Recognized prose led by standard POSIX root directory names (`OPENCODE_ROOT_PATH_SEGMENTS`, e.g. `/tmp contains ...`) as ordinary user input in `AcpDriver.sendPrompt` (`acp-driver.ts`) unless OpenCode explicitly advertises a slash command with that name. |

## Round 73 (`impl-4-review-73.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P2 | Preserve diagnostics from failed ACP file operations | Confirmed | Added `buildFailedFileDiagnosticItem` in `acp-driver.ts` so failed `edit`/`delete`/`move` tool calls with `outputText` keep their failed `file_change` card(s) and emit a companion `${itemId}:output` `tool_call` item carrying the diagnostic text (both during tool updates and on failed turn settlement). |
| 2 | P2 | Preserve explicit ACP operations when merging streamed diffs | Confirmed | Exported `isExplicitDiffOperation` and `markExplicitDiffOperation` from `acp-protocol.ts`, skipped heuristic overrides on explicit diffs in `resolveDiffOperationsFromRawInput`, and preserved explicit operation precedence and WeakSet provenance across `mergeStreamedDiffEntry` in `acp-driver.ts`. |
| 3 | P2 | Report when a resumed ACP session cannot restore Plan mode | Confirmed | Checked `applyConfigSetter("mode", "plan")` results and `currentMode !== "plan"` during startup resume for Kimi, Antigravity, and OpenCode in `acp-driver.ts`, rejecting startup before publishing `session.config` whenever a v2 peer returns non-Plan mode without a mode setter (or fails to enter Plan mode). |

## Round 74 (`impl-4-review-74.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P2 | Ignore ACP idle updates before the prompt is sent | Confirmed | Added `promptDispatched` on `ActiveTurnState` in `acp-driver.ts`, set synchronously right before `rpc.request("session/prompt", ...)` (in both immediate and delayed Kimi skill-discovery paths), and gated `state_update: idle` handling on `activeTurn.promptDispatched` so delayed resume `idle` updates during Kimi skill discovery cannot prematurely complete the turn while pre-ack `idle` after dispatch still completes immediately. |
| 2 | P2 | Verify the peer entered Plan mode before publishing it | Confirmed | Updated `applyConfigSetter` (`acp-driver.ts`) to sync `sessionModes.currentModeId` from returned `configOptions` rather than prematurely overwriting it, and validated `targetMode === "plan" && currentMode !== "plan"` in `applyModePatch` across Antigravity, OpenCode, and Kimi so live `setConfig({ mode: "plan" })` rejects whenever the peer stays in a non-Plan mode. |
| 3 | P2 | Checkpoint structured search results while they stream | Confirmed | Emitted append-only `item.delta` (`field: "output"`) for streamed `file_search` chunks (both first chunk and subsequent O(1) buffered chunks) in `acp-driver.ts` so `SdkSessionManager` persists 4 KiB checkpoints to `.sdk.jsonl` without rebuilding the full match list on every chunk. |
| 4 | P2 | Keep explicit ACP file operations ahead of patch inference | Confirmed | Returned early on `explicitDiffOperations.has(diff)` at the top of `resolveDiffOperationsFromRawInput` (`acp-protocol.ts`) so explicit v2 `changes[]` operations (e.g. `copy` -> `"create"`) always take precedence over `rawInput.patchText` header inference; updated the v1 `rawInput.patchText` cache test in `acp-driver.test.ts` to emit v1 diffs. |

## Round 75 (`impl-4-review-75.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P2 | Restore checkpointed search matches in transcript snapshots | Confirmed | Extracted `parseStructuredSearchOutputText(rawOutput, maxMatches)` into `acp-protocol.ts` (reused by both `acp-driver.ts` and `sdk-session-manager.ts`) and populated bounded 200-match previews + exact `totalMatches` in `SdkSessionManager.hydrateFromPersistedLines` for `file_search` items that received append-only checkpoints before restart. |
| 2 | P2 | Preserve existing search matches in paged output | Confirmed | Added `replaceFileSearchOutput?: boolean` on `PersistedSdkRecord` for oversized split `file_search` upserts (`sdk-session-manager.ts`), seeded append-only `file_search` `item.delta` records from `formatFileSearchMatchesOutput(item.matches)` when `replaceFileSearchOutput` is unset, and emitted pure append-only `update.text` deltas from `acp-driver.ts` so neither format drops or duplicates the prefix. |
| 3 | P2 | Verify that the ACP peer actually left Plan mode | Confirmed | Validated `targetMode !== "plan" && (prevCurrentMode === "plan" || prevLogicalGuardedMode === "plan") && (currentMode === "plan" || peerNativeMode === "plan")` in `applyModePatch` (`acp-driver.ts`), rolling back and rejecting whenever the peer acknowledges a non-Plan switch while remaining in `"plan"`. |

## Round 76 (`impl-4-review-76.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P2 | Preserve grouped grep context in search checkpoints | Confirmed | Added `extractTrailingSearchGroupPath` in `acp-protocol.ts` and carried `pendingSearchGroupHeader` across `file_search` upserts in `acp-driver.ts` so streamed grouped-grep `Line N:` continuation deltas preserve their active file header (including dangling headers for a new file), and fell back to `lastMatchPath` in `parseStructuredSearchOutputText` so reconstructed `path:line:preview` checkpoint prefixes also associate subsequent `Line N:` lines with their file on recovery. |

## Round 77 (`impl-4-review-77.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P2 | Preserve the grep file header across newline-prefixed chunks | Confirmed | Matched optional leading `\r?\n` in `formatSearchOutputDelta` (`acp-driver.ts`) and stripped leading newlines before prepending `${pendingHeader}:\n` so chunks starting with `\n  Line N:` after a header-terminated upsert preserve the new file header. |
| 2 | P3 | Preserve line numbers on checkpointed matches without previews | Confirmed | Always emitted the trailing `:` preview delimiter for numbered matches (`${match.path}:${match.line}:${match.preview ?? ""}`) in `formatFileSearchMatchesOutput` (`sdk-session-manager.ts`) so preview-less numbered matches round-trip with their line number intact. |

## Round 78 (`impl-4-review-78.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P2 | Rebuild search previews from retained output after compaction | Confirmed | Rebuilt bounded 200-match previews in `SdkSessionManager.hydrateFromPersistedLines` for any `file_search` entry in `fileSearchFullOutputByItemId` whose `matches` array is missing or empty (including compacted `replaceFileSearchOutput: true` metadata checkpoints), while preserving authoritative `totalMatches`. |
| 2 | P2 | Refresh the effort default when changing models by option ID | Confirmed | Routed `setConfig({ options: { [modelOptionId]: ... } })` through `applyConfigSetter("model", ...)` and checked `isModelConfigUpdate` in `applyConfigSetter` (`acp-driver.ts`) so changing models by advertised option ID refreshes `sessionDefaultEffort` identically to top-level `setConfig({ model })`. |

## Round 79 (`impl-4-review-79.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P2 | Preserve search lines split across ACP updates | Confirmed | Tracked `pendingSearchEndedMidLine` and `pendingSearchMidLineBytes` on `TrackedToolItem` in `acp-driver.ts` so a non-newline-prefixed chunk continuing a mid-line `file_search` upsert flushes the completed match via `item.upsert` (on newline or 4 KiB checkpoint) instead of emitting an ambiguous delta that splits the line, then resumes O(1) append-only `item.delta` streaming on subsequent lines. |
| 2 | P2 | Preserve the effort default when reselecting the active model | Confirmed | Guarded `sessionDefaultEffort` refresh in `applyConfigSetter` (`acp-driver.ts`) on `currentModel !== prevModel` so reselecting the already-active model does not overwrite the model's saved default effort with the user's current override. |

## Round 80 (`impl-4-review-80.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P2 | Preserve split search matches when the output becomes structured | Confirmed | Updated `pendingSearchEndedMidLine` and `pendingSearchGroupHeader` on every `file_search` upsert in `tool_call_content_chunk` (`acp-driver.ts`), including unstructured `tool_call` -> `file_search` transitions, so a subsequent chunk finishing a split match line flushes cleanly without inserting a bogus newline. |
| 2 | P2 | Capture the prior model before awaiting the config setter | Confirmed | Captured `prevModelBeforeRpc` and `preUpdateModelOptionId` before awaiting `rpc.request` in `applyConfigSetter`, and also refreshed `sessionDefaultEffort` when `config_option_update` notifications change `currentModel` (`acp-driver.ts`), so peers that emit `config_option_update` before replying to a model switch still refresh the new model's effort default. |

## Round 81 (`impl-4-review-81.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P2 | Preserve the line break after oversized search checkpoints | Confirmed | Tracked `fileSearchAwaitingAppendNewline` on `LiveSdkSession` (`sdk-session-manager.ts`) so the first append-only `item.delta` following `replaceFileSearchOutput: true` split chunks inserts a `\n` separator when neither side carries one, matching live execution byte-for-byte. |

## Round 82 (`impl-4-review-82.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P2 | Persist buffered search text before appending the next line | Confirmed | Guarded the newline-prefixed fast-path bypass in `acp-driver.ts` with `(existing.pendingSearchChunks?.length ?? 0) === 0` so a newline-prefixed chunk arriving after a buffered mid-line continuation flushes the buffered text via `item.upsert` instead of dropping it. |

## Round 83 (`impl-4-review-83.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P2 | Keep split search results on the delta path | Confirmed | Split mid-line continuation chunks at the first line break in `acp-driver.ts`: flushed only the completed partial line via a single `item.upsert` (clearing `pendingSearchEndedMidLine`), emitted the remaining tail via O(1) `item.delta` (keeping all subsequent split-line chunks on the delta path in strictly linear O(N) log size), and used geometric backoff (`Math.max(4096, existingOutputBytes)`) for newline-free continuations. |

## Round 84 (`impl-4-review-84.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P2 | Preserve grep file headers across split ACP chunks | Confirmed | Expanded `formatSearchOutputDelta` (`acp-driver.ts`) to also preserve `pendingSearchGroupHeader` when a chunk begins with any split prefix of `Line <digits>:` (`L`, `Li`, `Lin`, `Line`, `Line `, `Line N`), keeping the active file header on the delta path across chunk splits. |
| 2 | P3 | Load the Taskflow skill only once in OpenCode SDK sessions | Confirmed | Removed the redundant `ctx.skillPath` entry from `OPENCODE_CONFIG_CONTENT.instructions` in `acp-driver.ts` because `ctx.systemPrompt` already embeds the Taskflow skill on the SDK launch path. |

## Round 85 (`impl-4-review-85.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P1 | Verify Antigravity enters guarded mode before publishing | Confirmed | Verified peer native mode is `"default"` (or unset) whenever Antigravity or Kimi startup requests guarded `"default"` mode (across launch, resume, fallback, and missing-config reset in `acp-driver.ts`), rejecting startup before publishing `session.config` if an autonomous peer mode lacks a mode setter or refuses to switch. |
| 2 | P2 | Checkpoint long search matches before the next newline | Confirmed | Replaced fragile mid-line buffering and group-header reconstruction in `acp-driver.ts` with lossless `rawSearchDeltaStreamed` append-only `item.delta` streaming from byte 0 (emitting a running `file_search` shell card + exact raw text deltas on every chunk, and parsing once into final `matches` on completion/turn end), guaranteeing 4 KiB checkpoints and strictly linear O(N) log growth for all split, grouped, and newline-free search streams. |

## Round 86 (`impl-4-review-86.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P2 | Replace preliminary search matches when raw output starts | Confirmed | Checked `prevSearchHadPreliminaryMatches` in `tool_call_content_chunk` (`acp-driver.ts`) and emitted the empty `runningSearchShell` `item.upsert` before the first raw `item.delta` so preliminary `locations` matches are replaced rather than prepended and duplicated on replay. |
| 2 | P2 | Keep grouped grep matches under the correct file | Confirmed | Added `SEARCH_EXTENSIONLESS_GROUP_HEADER_RE` lookahead (when followed by `Line N:`) in `parseStructuredSearchOutputText` (`acp-protocol.ts`) to recognize extensionless root files such as `Dockerfile:`, and cleared `lastMatchPath` on `Found N matches` and unrecognized lines so stray `Line N:` entries never inherit a previous file's path. |

## Round 87 (`impl-4-review-87.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P2 | Preserve grouped grep file headers during log compaction | Confirmed | Exported zero-allocation `advanceSearchGroupPath` from `acp-protocol.ts` and tracked discarded `file_search` group headers in `TaskStore.compactSdkLogBuffer` (`task-store.ts`), emitting a compact `item.delta` (`"${path}:\n"`) right after the synthesized `file_search` metadata checkpoint whenever compaction cuts mid-file-group so retained `Line N:` deltas remain parseable after restart. |
| 2 | P2 | Skip ACP transcript scans when resuming Claude or Codex | Confirmed | Gated `hasPriorNonSlashUserPrompt`, `extractLastSdkSessionConfig`, `extractLastSdkSessionUsage`, and `extractOpenSdkProposedPlans` in `session-lifecycle.ts` strictly to ACP agents (`opencode`, `kimi`, `antigravity`), keeping only `hasPriorSdkTurns` for Codex and zero extra transcript scans for Claude. |

## Round 88 (`impl-4-review-88.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P2 | Preserve grep file headers across split log checkpoints | Confirmed | Replaced stateless `advanceSearchGroupPath` with stateful `advanceSearchGroupState` (`SearchGroupTrackState`) in `acp-protocol.ts` to carry incomplete lines across 4 KiB checkpoint boundaries during `TaskStore.compactSdkLogBuffer` (`task-store.ts`), and trimmed any leading orphaned partial-line fragment from the first retained delta when compaction cuts mid-line so retained `Line N:` rows restore cleanly under their active file header. |

## Round 89 (`impl-4-review-89.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P2 | Preserve split grep headers during SDK log compaction | Confirmed | Reassembled split lines across the compaction cut boundary via `advanceSearchGroupState` in `TaskStore.compactSdkLogBuffer` (`task-store.ts`) before trimming the leading partial fragment, updating the emitted group header delta (with reserved headroom under `keepBytes`) so a split filename header (`src/ne` + `w.ts:\n`) restores matches under `src/new.ts` rather than `src/old.ts`. |

## Round 90 (`impl-4-review-90.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P2 | Preserve split first grep headers during SDK log compaction | Confirmed | Iterated all `discardedSearchGroupStates` entries with a present `file_search` checkpoint (rather than only `searchHeaderPrefixIndex.keys()`) when building `midLineTrimStates` and `reservedHeaderGrowthBytes` in `TaskStore.compactSdkLogBuffer` (`task-store.ts`), so splitting the very first file header (`src/ne` + `w.ts:\n`) across the compaction cut reassembles and emits `src/new.ts:\n` instead of attributing matches to `w.ts`. |

## Round 91 (`impl-4-review-91.md`, `gpt-6.2-sol`)

| # | Severity | Summary | Verdict | Action |
|---|---|---|---|---|
| 1 | P2 | Preserve search cards when compaction trims their upsert | Confirmed | Replaced the `cp.line.byteLength < dropped.byteLength` filter in `TaskStore.compactSdkLogBuffer`'s tail-trimming loop (`task-store.ts`) with `(retainedDeltaCounts.get(cp.itemId) ?? 0) > 0` so an already-compact `file_search` (or other streaming card) upsert pushed out by pinned session records retains its metadata checkpoint whenever its output deltas survive. |


## Round 92 (`impl-4-review-92.md`)

| # | Severity | Summary | Disposition | Action |
|---|----------|---------|-------------|--------|
| 1 | P2 | Settle search cards when restoring an interrupted turn | Confirmed | Updated `SdkSessionManager.hydrateFromPersistedLines` (`sdk-session-manager.ts`) to settle any item left with `status === "running"` (`completed` if its turn completed, otherwise `failed`) alongside clearing `streaming`, while preserving recovered `file_search` `matches` and `totalMatches`. |
| 2 | P2 | Preserve extensionless grep headers across checkpoint splits | Confirmed | Replaced single-chunk lookahead in `advanceSearchGroupState` (`acp-protocol.ts`) with deferred `pendingGroup` state on `SearchGroupTrackState` (plus exported `isSearchGroupMatchLine`), and resolved pending extensionless headers across compaction boundaries in `TaskStore.compactSdkLogBuffer` (`task-store.ts`) for mid-`Line N:`, post-header, and mid-header splits without exceeding `keepBytes`. |


## Round 93 (`impl-4-review-93.md`)

| # | Severity | Summary | Disposition | Action |
|---|----------|---------|-------------|--------|
| 1 | P1 | Verify native approval mode after live changes | Confirmed | Updated `applyModePatch` and Antigravity `permissionMode` handling in `acp-driver.ts` so Kimi and Antigravity reject live mode/permission changes whenever the peer reports a non-`"default"` native mode (e.g. autonomous `"auto"`/`"accept-edits"`) instead of updating `approvalPolicyMode` or publishing `session.config`. |
| 2 | P2 | Keep the latest item checkpoint during log compaction | Confirmed | Tracked `itemCheckpointPrefixIndex` in `TaskStore.compactSdkLogBuffer` (`task-store.ts`) so when the tail-trimming loop drops a newer `item.upsert` for an already-checkpointed item (e.g. a `tool_call` upgraded to `file_search`), it replaces the existing checkpoint in place with the latest metadata checkpoint and refreshes `orphanedFileSearchMeta` / search group header state. |


## Round 94 (`impl-4-review-94.md`)

| # | Severity | Summary | Disposition | Action |
|---|----------|---------|-------------|--------|
| 1 | P2 | Retry restoring grep headers after trimming the log | Confirmed | Parameterized `syncSearchHeaderDelta(itemId, enforceKeepBytes)` in `TaskStore.compactSdkLogBuffer` (`task-store.ts`) so in-loop header updates only check `maxPrefixBytes` (letting the `tailStart` loop trim tail lines to fit), reserved headroom for unemitted active headers in `reservedHeaderGrowthBytes()`, and retried any pending active headers with `enforceKeepBytes = true` after the trimming loops finish. |
| 2 | P2 | Do not mark background commands successful on restore | Confirmed | Updated `SdkSessionManager.hydrateFromPersistedLines` (`sdk-session-manager.ts`) to settle any item left `status === "running"` unconditionally to `"failed"` (never `"completed"`), preventing unfinished Claude background commands from appearing successful when their parent turn finished before restart. |


## Round 95 (`impl-4-review-95.md`)

| # | Severity | Summary | Disposition | Action |
|---|----------|---------|-------------|--------|
| 1 | P2 | Settle abandoned Kimi plan reviews on resume | Confirmed | Updated `SdkSessionManager.hydrateFromPersistedLines` (`sdk-session-manager.ts`) to settle ACP `proposed_plan` items tied to cleared plan approval/Kimi `user_input` requests (or non-completed Kimi turns) from `"proposed"` to `"rejected"` while preserving `markdown` and leaving non-blocking ACP v2 `plan_proposed` cards intact. |
| 2 | P2 | Preserve unresolved Claude background commands on resume | Confirmed | Scoped hydration `status === "running"` -> `"failed"` settlement in `SdkSessionManager.hydrateFromPersistedLines` (`sdk-session-manager.ts`) to ACP sessions (`opencode`, `kimi`, `antigravity`), leaving unresolved Claude background commands open so Claude's post-resume `task_notification` reconciles their actual result. |
