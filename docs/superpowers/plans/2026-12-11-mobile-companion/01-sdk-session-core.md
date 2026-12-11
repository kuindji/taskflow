# Section 1: SDK session core, persistence, lock-safe teardown, and WS handlers

**Reads first:** `handoff.md`, `../2026-12-11-mobile-companion.md` (Global constraints, Cross-section interfaces, Review focus), spec §1–§2.

**Goal:** Add shared SDK types and WS constants, extend `SessionRef` / `SessionCreateResponse` with `mode`, extend `TaskStore`'s flat `<ownerId>--<sessionId>.*` history and crash-repair helpers for `.sdk.jsonl`, build `SdkSessionManager` (stream `generation`, coalesced deltas, whole-frame byte budgets, `SDK_SESSION_HISTORY_PAGE`, paginated `SDK_SESSION_ITEM_DETAIL`, drain resync, scoped `sdk-agent` child tokens, exact tray status), implement lock-safe two-phase `drainOwnerSessionsForRemoval`, fix worktree init-timeout cleanup, add Windows-safe `POST /api/system/shutdown`, and register `MSG.SDK_*` WS handlers verified against a fake driver.

## Task 1: Shared types and WS message constants

- [ ] `packages/shared/src/types/agent.ts`: add `SessionMode = "cli" | "sdk"`, `SDK_SUPPORTED_AGENT_TYPES = ["claude", "codex", "opencode", "kimi", "antigravity"] as const`, `type SdkAgentType = (typeof SDK_SUPPORTED_AGENT_TYPES)[number]`, and `supportsSdkMode(value: unknown): value is SdkAgentType`. Export them.
- [ ] `packages/shared/src/types/task.ts`: add optional `mode?: SessionMode` to `SessionRef` (absent = `"cli"`) and optional `setupError?: string` to `TaskWorktree`.
- [ ] `packages/shared/src/types/sdk.ts` (new): define the canonical SDK types from spec §2:
  - `SdkTurnStatus`, `SdkItemStatus`, `SdkFileSearchMatch`, `SdkTurnItem` (all 11 variants, with `*Truncated?: boolean` on `text`, `output`, `diff`, `content`, `markdown` and `proposed_plan.status: "proposed" | "approved" | "rejected"`), `SdkApprovalDecision = "allow_once" | "allow_session" | "allow_always" | "deny"`, `SdkPendingApprovalRequest` (`requestKind` includes `"plan"`), `SdkUserInputQuestion`, `SdkPendingUserInputRequest`, `SdkPendingRequest`, `SdkUsageTotals`, `SdkTurnSummary`, `SdkSessionSnapshot` (`generation`, `lastSequence`, `hasMoreHistory`, `historyCursor?`), `SdkStreamEvent`, `SdkStreamEnvelope`.
  - WS payloads: `SdkSessionSubscribePayload` (`{ sessionId: string; afterGeneration?: string; afterSequence?: number }`), `SdkSessionSubscribeResponse` (`{ kind: "snapshot"; snapshot: SdkSessionSnapshot } | { kind: "delta"; sessionId: string; generation: string; events: SdkStreamEnvelope[]; lastSequence: number }`), `SdkSessionUnsubscribePayload`, `SdkSessionResyncEvent` (`{ sessionIds: string[] }`), `SdkSessionHistoryPagePayload` (`{ sessionId: string; cursor: string; limitBytes?: number }`), `SdkSessionHistoryPageResponse` (`{ items: SdkTurnItem[]; nextCursor: string | null; hasMore: boolean }`), `SdkSessionPromptPayload`, `SdkSessionInterruptPayload`, `SdkSessionRespondRequestPayload`, `SdkSessionSetConfigPayload`, `SdkSessionItemDetailPayload` (`{ sessionId: string; itemId: string; field: "output" | "diff" | "content" | "text" | "markdown"; offset?: number; limit?: number }`), `SdkSessionItemDetailResponse` (`{ chunk: string; nextOffset: number | null; totalBytes: number }`), `SdkSessionEventBroadcast`, `SdkPendingRequestsChangedEvent`, `SdkPendingRequestsListResponse`.
- [ ] `packages/shared/src/constants.ts`: add `SDK_SESSION_SUBSCRIBE`, `SDK_SESSION_UNSUBSCRIBE`, `SDK_SESSION_RESYNC`, `SDK_SESSION_HISTORY_PAGE`, `SDK_SESSION_PROMPT`, `SDK_SESSION_INTERRUPT`, `SDK_SESSION_RESPOND_REQUEST`, `SDK_SESSION_SET_CONFIG`, `SDK_SESSION_ITEM_DETAIL`, `SDK_SESSION_EVENT`, `SDK_PENDING_REQUESTS_CHANGED`, `SDK_PENDING_REQUESTS_LIST`.
- [ ] `packages/shared/src/types/ws.ts`: add `mode?: SessionMode` to `SessionCreatePayload`, `mode: SessionMode` to `SessionCreateResponse`, and `mode?: SessionMode` to `SessionStatusEvent`. Re-export SDK types from `packages/shared/src/index.ts`.
- [ ] Write `packages/shared/src/types/sdk.test.ts` covering `supportsSdkMode`.

## Task 2: Flat `.sdk.jsonl` persistence, boot repair, and `ws/server.ts` unicast/disconnect

- [ ] `packages/backend/src/services/task-store.ts`:
  - Store SDK transcripts flat under `config.sessionLogsDir`: `<ownerId>--<sessionId>.sdk.jsonl`.
  - Add one shared parser `parseSessionHistoryFile(filename): { ownerId: string; sessionId: string; kind: "pty" | "sdk" } | null` checking `.sdk.jsonl` BEFORE `.jsonl`.
  - Add `appendSdkSessionEvents(ownerId, sessionId, lines: string[])` and `readSdkSessionEvents(ownerId, sessionId)` (tolerating a torn trailing line after crash; 32 MiB cap).
  - Extend `repairMovedSessions`, `sweepOrphanSessionLogs`, `moveSessionHistory`, `deleteSessionHistory`, `deleteSessionHistories`, and owner-wide cleanup to handle both `.jsonl` and `.sdk.jsonl` via `parseSessionHistoryFile`.
  - Confirm `reconcileSessionList` preserves `mode: "sdk"` on interrupted agent sessions.
- [ ] `packages/backend/src/ws/server.ts`:
  - Change `onDisconnect` to maintain a `Set<(clientId: string) => void>` of disconnect listeners so adding `sdkSessionManager.releaseClient` never overwrites `fileWatcher.releaseClient`.
  - Maintain `clientsById` and per-socket `dirtySdkSessions`; export `sendToClient(clientId, event, opts?: { sdkSessionId?: string }): boolean` recording backpressure drops and emitting `MSG.SDK_SESSION_RESYNC` in `websocket.drain`.
- [ ] `packages/backend/src/services/tray-state-tracker.ts`:
  - Add `setExactSessionStatus(sessionId, status: "working" | "attention" | null)` bypassing the 3-second PTY inactivity timer.
- [ ] Write tests:
  - `packages/backend/src/services/__tests__/task-store-sdk-logs.test.ts`: flat `<ownerId>--<sessionId>.sdk.jsonl` append/read (with torn trailing line), `moveSessionHistory`, `repairMovedSessions` reboot at each commit point of a move, `deleteSessionHistory`, owner-wide delete, `sweepOrphanSessionLogs`, and boot reconciliation preserving `mode: "sdk"`.
  - `packages/backend/src/ws/server.test.ts`: multi-listener `onDisconnect`, unicast `sendToClient`, and `SDK_SESSION_RESYNC` on drain after backpressure.

## Task 3: `TextDeltaCoalescer`, `SdkSessionDriver` interface, scoped `sdk-agent` tokens, and `SdkSessionManager`

- [ ] `packages/backend/src/services/sdk/types.ts` (new): define `SdkDriverStartContext`, `SdkDriverCallbacks`, `SdkDriverHandle`, and `SdkSessionDriver`.
- [ ] `packages/backend/src/services/sdk/delta-coalescer.ts` (new): batches `item.delta` chunks per `(itemId, field)` on a 40 ms timer, splits outgoing delta chunks to <= 64 KiB, and exposes synchronous `flush()` before any non-delta event or turn completion.
- [ ] `packages/backend/src/services/sdk/sdk-session-manager.ts` (new):
  - **Ephemeral per-session `sdk-agent` tokens & mandatory revocation:** mints a random 32-byte base64url token per live SDK session (`verifyAgentToken(token): { sessionId: string; owner: SessionOwnerRef } | null`), stored only in memory. Tracks `associatedMobileSessionIds: Set<string>` on each live session — recorded on mobile `SESSION_CREATE`, mobile `SESSION_RESUME`, AND any mobile `SDK_SESSION_PROMPT` / `SDK_SESSION_RESPOND_REQUEST` / `SDK_SESSION_SET_CONFIG` call (covering desktop-started sessions later controlled by mobile). Revoked immediately on `stopSession` / session exit AND mandatorily via `revokeAgentTokensForMobileSession(mobileSessionId)` / `revokeAllMobileAgentTokens()` when a paired device is revoked. SDK child processes receive this scoped token as `TASKFLOW_API_TOKEN`, NEVER the master desktop `apiToken`.
  - **Mobile subscriber ownership enforcement:** `sendToClient` transcript delivery and `getPendingRequestCounts(principal)` enforce active task/project owner visibility for `principal === "mobile"`. Expose `onSessionOwnerChanged(sessionId, newOwner)` called by `moveSession`, which immediately unsubscribes every `principal === "mobile"` client if `newOwner` is `master` or otherwise ineligible for mobile.
  - Tracks `startingSessionIds`, live sessions (`Map<string, LiveSdkSession>`), and `closingSessionIds` so `activeSessionCount()` (for `DataDirMigrator` busy checks) includes starting, running, and closing SDK sessions.
  - Mints `generation = crypto.randomUUID()` per live session; maintains a bounded ring buffer (max 128 events, max 512 KiB encoded); serializes `.sdk.jsonl` writes through `sessionQueue`.
  - **Whole-frame byte budgets:** caps `output`, `diff`, `content`, `text`, `markdown`, and request detail fields at 64 KiB in snapshots AND live `item.upsert` frames (`*Truncated: true`); caps encoded snapshots at 1 MiB (latest window + `hasMoreHistory: true` + `historyCursor`) and live events at 256 KiB; implements `getHistoryPage(sessionId, cursor, limitBytes)` and `getItemDetail(sessionId, itemId, field, offset, limit = 128 * 1024)`.
  - `subscribe(clientId, sessionId, afterGeneration?, afterSequence?)` registers subscriber atomically before reading cursor; `getPendingRequestCounts()` returns authoritative open counts for `MSG.SDK_PENDING_REQUESTS_LIST`.
  - `stopSession(sessionId)`: idempotent, awaited shutdown — marks closing (refusing new prompts), revokes the session's `sdk-agent` token, cancels open pending requests, awaits `handle.close()` (escalating to `process-stopper.ts`), and flushes/drains `.sdk.jsonl` writes.
- [ ] Wire `verifyAgentToken` into `packages/backend/src/ws/auth.ts` and `packages/backend/src/api/router.ts`: `principal === "sdk-agent"` is allowed ONLY on HTTP `taskflow-cli` routes scoped to its own `owner` (task info/log/attr, project info/attr, devserver add/remove), explicitly denying `/api/browser/*`, `/cdp/*`, `/api/settings*`, `/api/mobile/*`, `/api/system/*`, and all WS upgrades.
- [ ] Write `packages/backend/src/services/sdk/__tests__/sdk-session-manager.test.ts`:
  - Delta coalescing + <= 64 KiB chunk split; stream `generation` change forces snapshot.
  - Whole-frame byte budgets (assistant text, plan markdown, command output) on snapshots + live upserts, `getHistoryPage` retrieving older retained pages, and paginated `getItemDetail`.
  - Scoped `sdk-agent` token accepted on own task log route, rejected on `/api/browser/tabs`, `/api/settings`, WS upgrade, and immediately rejected after `stopSession`.
  - `stopSession` during active turn + pending approval refuses new prompts, cancels approval, and drains writes.

## Task 4: Lifecycle mode contract, lock-safe owner teardown, init-timeout fix, Windows-safe shutdown, and WS handlers

- [ ] `packages/backend/src/services/session-lifecycle.ts`:
  - Keep `createSession(...) => Promise<string>` compatible for existing internal/automation callers and add `createSessionWithMeta(...) => Promise<{ sessionId: string; mode: SessionMode }>` for `handlers/session.ts`.
  - Persist merged effective `agentOptions` on `SessionRef` at initial launch; on `resumeSession`, ALWAYS use `resumeSession.mode ?? "cli"` and restore saved `resumeSession.agentOptions` verbatim (without re-merging newer `settingsToAgentOptions` over omitted fields!).
  - Force `"cli"` for `shell`/`editor`/`flow`/`remoteControl`/`internal` (throwing if `mode: "sdk"` requested); reject explicit `mode: "sdk"` on `!supportsSdkMode(type)`; reject SDK launch on any task with `worktree.enabled && !worktree.path`.
  - When `mode === "sdk"` and `opts.prompt` is supplied, start the first SDK turn with `opts.prompt`.
  - **Lock-safe two-phase `drainOwnerSessionsForRemoval(ownerKeys)` (including in-flight launches):**
    1. Every launch (`createSession` / `createSessionWithMeta`) registers its in-flight start handle in `startingByOwner` under the owner fence before asynchronous spawn (rejecting immediately if the owner is in `removingOwners`).
    2. Under `taskStore.withOwnerLocks(ownerKeys)`, add `ownerKeys` to `removingOwners` (fencing out new launches and moves) and snapshot BOTH persisted `sessionIds` AND in-flight `startingByOwner` handles.
    3. Release owner locks, settle/cancel all in-flight starts, then `await Promise.all(sessionIds.map((id) => stopSession(id)))` (outside owner locks — prevents AB-BA deadlock with `moveSession`'s `sessionQueue` -> `withOwnerLocks` order!).
    4. Caller reacquires owner locks to remove owner data and clears `removingOwners` in `finally`.
  - Use `drainOwnerSessionsForRemoval` across ALL WS & HTTP owner cleanup paths: `index.ts`, `handlers/task.ts`, `handlers/project.ts` (`MSG.PROJECT_REMOVE`), `api/routes/task-routes.ts`, and `api/routes/project-routes.ts`.
  - Update `DataDirMigrator`'s `findBusyReason` callback in `index.ts` to count `sdkSessionManager.activeSessionCount() > 0`.
  - Graceful shutdown (`prepareForShutdown`): set `acceptingLaunches = false` and `acceptingMoves = false`, await/cancel in-flight `startingSessionIds` and `movesInFlight`, mark live agent refs `"interrupted"`, close PTYs and SDK sessions, and drain both PTY and SDK queues before exit.
- [ ] `packages/backend/src/services/worktree-setup.ts` & `packages/ui/src/components/sidebar/pending-task-starts.ts`:
  - On worktree creation error, nonzero init command exit (`result !== 0`), OR 5-minute init command timeout (`result === "timeout"`, after stopping the init PTY session `ptyManager.close(initSessionId)` and awaiting its exit), persist `worktree.setupError` (keeping `path: null`, never publishing readiness!) and broadcast `TASK_UPDATED`.
  - Update desktop `packages/ui/src/components/sidebar/pending-task-starts.ts` so `takeReadyStarts` cancels and drops queued auto-starts (surfacing the error instead of falling back to the main checkout!) whenever `task.worktree.setupError` is present.
- [ ] Cross-platform graceful backend quit:
  - Backend: add authenticated local-only `POST /api/system/shutdown` (`packages/backend/src/api/routes/settings-routes.ts` or `system-routes.ts`, local principal only) that triggers the backend's graceful shutdown routine and replies `202`.
  - Electron (`electron/src/backend-manager.ts` & `electron/src/main.ts`): add `stopBackendGracefully()` that sends `POST /api/system/shutdown` with the local `apiToken` and waits up to 5 s for `backendProcess` to exit before falling back to `backendProcess.kill()`. Call it from `main.ts` quit handling so Windows quits drain SDK sessions cleanly.
- [ ] `packages/backend/src/handlers/session.ts`:
  - Destructure and validate `mode` in `MSG.SESSION_CREATE`, call `createSessionWithMeta`, return `{ sessionId, mode }`.
  - Reject PTY-only messages (`SESSION_INPUT`, `TERMINAL_RESIZE`, `SESSION_SNAPSHOT`, `SESSION_HISTORY`) on SDK sessions.
  - Register `MSG.SDK_SESSION_SUBSCRIBE`, `MSG.SDK_SESSION_UNSUBSCRIBE`, `MSG.SDK_SESSION_HISTORY_PAGE`, `MSG.SDK_SESSION_PROMPT`, `MSG.SDK_SESSION_INTERRUPT`, `MSG.SDK_SESSION_RESPOND_REQUEST`, `MSG.SDK_SESSION_SET_CONFIG`, `MSG.SDK_SESSION_ITEM_DETAIL`, `MSG.SDK_PENDING_REQUESTS_LIST`.
- [ ] Pin HTTP `POST /api/sessions` (`packages/backend/src/api/routes/session-routes.ts`) to `mode: "cli"` unless explicitly opting in.
- [ ] Write `packages/backend/src/handlers/__tests__/session-sdk.test.ts` covering:
  - Create with `mode: "sdk"` + `prompt`, pending worktree rejection, init-timeout AND nonzero-exit `setupError` (verifying desktop `takeReadyStarts` cancels pending start rather than launching in main checkout), resume preserving verbatim saved `mode` & `agentOptions`.
  - Concurrency tests: `moveSession` racing `TASK_ARCHIVE` and desktop `MSG.PROJECT_REMOVE` (`handlers/project.ts`), PLUS an in-flight async launch racing `TASK_ARCHIVE` / `MSG.PROJECT_REMOVE`, all completing with zero deadlock and zero orphaned processes.
  - Archive, delete, project remove, data-dir migration busy check, `POST /api/system/shutdown`, and Electron `stopBackendGracefully()` waiting for backend exit (with an active turn + open pending approval) before `kill()` fallback.

## Verification & commit

```bash
bun test packages/shared/src/types/sdk.test.ts
bun test packages/backend/src/services/__tests__/task-store-sdk-logs.test.ts
bun test packages/backend/src/services/sdk/__tests__/sdk-session-manager.test.ts
bun test packages/backend/src/handlers/__tests__/session-sdk.test.ts
bun test packages/backend/src/ws/server.test.ts
bun run --filter @taskflow/shared typecheck
bun run --filter @taskflow/backend typecheck
bun run --filter taskflow typecheck
bun run lint
bun fmt <changed files>
```

Commit message: `feat(backend): add SDK session core, scoped agent tokens, flat persistence, and lock-safe teardown`
