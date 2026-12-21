# Section 2: Backend Queue Ownership, Durability, and Driver Steering

## Goal

Make `SdkSessionManager` the single source of truth for queued prompts across all SDK agents with reservation-safe draining, durable compaction-safe persistence, combined attachment budget validation, in-flight Stop gating, uncertain-delivery protection, and capability-gated active steering for Claude and Codex drivers.

## Files to Touch

- `packages/backend/src/services/media/attachments.ts`
- `packages/backend/src/services/task-store.ts`
- `packages/backend/src/services/sdk/types.ts`
- `packages/backend/src/services/sdk/sdk-session-manager.ts`
- `packages/backend/src/services/sdk/claude-driver.ts`
- `packages/backend/src/services/sdk/codex-driver.ts`
- `packages/backend/src/services/sdk/acp-driver.ts`
- `packages/backend/src/index.ts` (wire `resolveClaimedAttachments` alongside `claimAttachments`)
- `packages/backend/src/services/sdk/__tests__/sdk-session-manager.test.ts`
- `packages/backend/src/services/sdk/__tests__/claude-driver.test.ts`
- `packages/backend/src/services/sdk/__tests__/codex-driver.test.ts`
- `packages/backend/src/handlers/__tests__/session-sdk.test.ts`

## Tasks

### 2.1 Claimed Attachment Resolution & Combined Budget Claim (`packages/backend/src/services/media/attachments.ts`)

1. Add `resolveClaimed(sessionId: string, attachmentIds: readonly string[]): Promise<SdkPromptImage[]>` to `AttachmentStore`:
   - For each `id`, validate `ATT_ID.test(id)`, read `att/<id>.json` manifest (source of truth for `name`, `mimeType`, `sizeBytes`, `width`, `height`), derive `file = store.path(sessionId, "att", `${id}.${IMAGE_EXTENSIONS[manifest.mimeType]}`)`, verify `lstat(file)` is a regular file, and return the authoritative `SdkPromptImage`.
   - Reject with a clear error if any manifest or file is missing/corrupt.
2. Extend `claim(sessionId: string, pendingIds: string[], budget?: { existingCount: number; existingBytes: number; existingIds?: ReadonlySet<string> }): Promise<SdkPromptImage[]>`:
   - Under the locks, before promoting any pending upload, enforce:
     - `existingCount + pendingIds.length <= MEDIA_LIMITS.maxAttachments` (10)
     - `existingBytes + pendingBytes <= MEDIA_LIMITS.maxAttachmentBytesPerMessage` (20 MiB)
   - Also check canonical `att-*` ID uniqueness: if an idempotent claim resolves a `pending-*` ID to a canonical `att-*` ID already present in `budget.existingIds`, reject with `"Duplicate attachment"` (preventing duplicate canonical IDs across retained + new sets).
3. Wire `resolveClaimedAttachments` into `SdkSessionManagerDeps` right alongside `claimAttachments`.

### 2.2 Compaction-Safe Queue Checkpoint (`packages/backend/src/services/task-store.ts`)

Update `TaskStore.compactSdkLogBuffer(raw, keepBytes)`:
- Recognize persisted queue checkpoint records (`kind === "queue.checkpoint"`).
- Track the latest queue checkpoint line across the entire log (including an empty checkpoint `{ queuedPrompts: [], queueHeld: false }`).
- If that latest queue checkpoint fell outside the retained suffix, preserve it in the compacted output (matching how config/usage metadata checkpoints are preserved) so compaction NEVER drops active queued prompts and NEVER resurrects an already-drained queue.

### 2.3 Driver Handle Extensions (`packages/backend/src/services/sdk/types.ts`)

1. Add typed errors (exported from `types.ts`):
   - `SdkDefinitivePreDeliveryError extends Error`: signals the driver positively rejected the prompt/steer BEFORE executing or queueing it on the agent peer (safe to keep as a retryable queued item).
   - `SdkSteerUnsupportedError extends SdkDefinitivePreDeliveryError`: signals the peer confirmed mid-turn steering is unsupported (e.g. Codex `-32601` / `-32600`).
2. Add optional fields/methods to `SdkDriverHandle`:
   - `readonly activeSteering?: boolean;`
   - `validatePrompt?(text: string, images?: SdkPromptImage[]): void;`
   - `steerPrompt?(text: string, images?: SdkPromptImage[]): Promise<void>;`

### 2.4 Driver Implementations

1. **ACP Driver (`acp-driver.ts`)**:
   - Do not set `activeSteering`.
   - Extract OpenCode slash-command and image validation into a shared helper called from both `handle.validatePrompt` and `handle.sendPrompt`, throwing `SdkDefinitivePreDeliveryError` for pre-delivery rejections (closed, unsupported images, unsupported slash commands).

2. **Claude Driver (`claude-driver.ts`)**:
   - Set `activeSteering: true`.
   - Track `activeSteerUuids = new Set<string>()` (cleared when `activeTurnId` settles/resets).
   - Update `resolveTurnId` (line 1536): treat any frame whose `msgUuids` contains `activePromptUuid` OR an entry in `activeSteerUuids` as matching the active turn (never misrouted to background).
   - Update `handleResultMessage` (line 3061): update `matchesActivePrompt` so `resultUuids.some((u) => u === activePromptUuid || activeSteerUuids.has(u))` matches the active turn as well!
   - Update `interrupt()` (line 3855): check `result.receipt.still_queued` against `activePromptUuid` AND every UUID in `activeSteerUuids`. If any steered UUID appears in `still_queued`, immediately throw the Force Stop recommendation error (do NOT accept the original turn's `interrupted` settlement as cancellation of a queued steer); if only `activePromptUuid` is in `still_queued`, preserve existing prewait confirmation behavior.
   - Implement `handle.steerPrompt(text, images)`:
     - Throw `SdkDefinitivePreDeliveryError` if `closed || forceStopping || pendingStopOps.size > 0 || treeStopConfirmed`, if `activeTurnId === null` ("No active turn to steer"), or if `isSdkSlashCommandPrompt(text)` ("Slash commands must start a new turn").
     - Build `content = buildPromptContent(text, images)` (any unreadable image error here happens before queue push -> wrap in `SdkDefinitivePreDeliveryError`).
     - Allocate `steerUuid = randomUUID()`, add to `activeSteerUuids`, emit `emitPromptUserItem(activeTurnId, now, text, images)`, and push `{ type: "user", uuid: steerUuid, priority: "next", message: { role: "user", content }, parent_tool_use_id: null, session_id: nativeSessionId ?? "" }` into `promptQueue`.
     - Do not touch `activeTurnId` or `activePromptUuid` and do not emit a new `turn.started`. Do not set `client_composed: true` so `@path` mentions and Claude context keep working.

3. **Codex Driver (`codex-driver.ts`)**:
   - Set `activeSteering: true`.
   - Track per-turn primary prompt + steer correlation cleanly:
     - `turnPrimaryUserRawId = new Map<string, string>()` (native `rawId` bound to the turn's primary prompt)
     - `turnPrimaryPromptText = new Map<string, string>()` (trimmed text of the original `turn/start` prompt)
     - `pendingSteers: Array<{ steerId: string; fallbackId: string; text: string; attachments: SdkImageAttachment[]; matchedRawId?: string }>` (cleared in `evictUserMessageDedup` / `evictTurnCache`).
     - In `case "userMessage"`:
       1. If `userMessageCodexIdMap.has(rawId)`, reuse its canonical id.
       2. Check explicit correlation first: read optional `clientId` / `clientUserMessageId` from `rawItem` and match against `pendingSteers` by `steerId`. If matched, bind `rawId` to that steer's `fallbackId` (preserving its `attachments`), set `matchedRawId = rawId`, and map `userMessageCodexIdMap.set(rawId, canonicalId)`.
       3. Else if `!turnPrimaryUserRawId.has(turnId)`:
          - If `pendingSteers.length > 0` AND `existingTurnUserId === \`user-\${turnId}\`` (primary prompt is still synthetic fallback): only bind `rawId` to the synthetic primary row if `text` matches `turnPrimaryPromptText.get(turnId)` and does not match an unmatched steer; otherwise treat `rawId` as a steer/separate message (matching oldest unmatched steer if text matches, else using `rawId` as its own separate row) so a steer echo NEVER overwrites the primary prompt's fallback row!
          - Otherwise bind `rawId` to `existingTurnUserId ?? rawId` and record `turnPrimaryUserRawId.set(turnId, rawId)`.
       4. Else (primary prompt already bound to a different `rawId`): match oldest unmatched `pendingSteers` entry (inheriting its `fallbackId` + `attachments`), else use `rawId` as its own separate row.
   - Implement `handle.steerPrompt(text, images)`:
     - Throw `SdkDefinitivePreDeliveryError` if `closed || closing || forceStopping || !threadId` or `activeTurnId === null || dispatchingTurn`.
     - Allocate `steerId = randomUUID()`, `fallbackId = \`steer-\${steerId}\``, build `input`, and push a `pendingSteers` entry BEFORE calling RPC.
     - Call `await rpc.request("turn/steer", { threadId, expectedTurnId: activeTurnId, clientUserMessageId: steerId, input })`.
     - On RPC error: remove the unmatched `pendingSteers` entry.
       - If JSON-RPC error code is `-32601` (Method not found) or `-32600` referencing `turn/steer` / unknown method -> throw `new SdkSteerUnsupportedError(...)`.
       - If JSON-RPC server returned an explicit protocol rejection error (structured JSON-RPC error response from peer, e.g. `-32602` / invalid turn state, NOT transport EOF/close/timeout) -> throw `new SdkDefinitivePreDeliveryError(...)`.
       - If transport closed/timed out/broken pipe -> rethrow raw error (uncertain delivery!).
     - On RPC success: if `pendingSteers` entry was not yet matched by a native echo, emit a fallback `user_message` item with `id: fallbackId` (and register in `activeItemsById` / `userAttachmentsById`), so a late native echo updates `fallbackId` in place with zero duplicates.
   - Similarly in `codex-driver.ts` `sendPrompt`: throw `SdkDefinitivePreDeliveryError` for pre-write checks (closed/closing/forceStopping) and explicit JSON-RPC validation rejections before turn start; leave transport EOF/timeout errors as raw uncertain errors.

### 2.5 `SdkSessionManager` Queue State, Reservation, Scheduler, Durability, and Mutations (`sdk-session-manager.ts`)

1. **State fields**:
   - On `SdkSessionState`:
     - `queuedPrompts: SdkQueuedPrompt[];`
     - `queueHeld: boolean;`
     - `queueRevision: number;`
   - On `LiveSdkSession`:
     - `activeSteering: boolean;` (initialized from `handle.activeSteering === true`; downgrades to `false` on `SdkSteerUnsupportedError`)
     - `dispatchingPrompt: boolean;`
     - `stoppingCount: number;` (in-flight `interrupt()` counter)
     - `stopGeneration: number;` (incremented whenever `interrupt()` begins, so a send that started `claimAttachments` before Stop finished cannot escape the hold!)
     - `inFlightQueueOp: { promptId: string; revision: number; kind: "drain" | "promote"; stopGeneration: number } | null;`
     - `drainScheduled: boolean;`
     - `queueMutationChain: Promise<void>;` (per-session serial promise chain that serializes ALL queue state transitions — both RPC mutations AND driver-driven removals/holds — so `computeNext` always runs against the latest state and checkpoints never interleave or resurrect removed prompts)
     - `promptImagesById: Map<string, SdkPromptImage[]>;`

2. **Durable Serialized Persistence & Broadcast (`commitQueueChange`)**:
   - Signature: `commitQueueChange(session, computeNext: (current: { queuedPrompts: SdkQueuedPrompt[]; queueHeld: boolean; activeSteering: boolean }) => { queuedPrompts: SdkQueuedPrompt[]; queueHeld: boolean; activeSteering?: boolean }, opts?: { bypassAdmissionCap?: boolean }): Promise<void>`.
   - Serialized via `session.queueMutationChain`: inside the critical section, compute `next` from the current live state, validate bounds (`next.queuedPrompts.length <= SDK_MAX_QUEUED_PROMPTS` and `jsonByteLength(...) <= SDK_MAX_QUEUE_BYTES` unless `opts?.bypassAdmissionCap` is set for recording an `uncertain` delivery fallback), persist `{ v: 1, timestamp, kind: "queue.checkpoint", queuedPrompts: next.queuedPrompts, queueHeld: next.queueHeld }` via `await this.deps.taskStore.appendSdkSessionEvents(...)` inside `this.deps.sessionQueue.run(sessionId, ...)` **BEFORE** mutating `session.queuedPrompts`, `session.queueHeld`, `session.activeSteering`, and incrementing `session.queueRevision`!
     - If append fails, throw immediately; live in-memory state stays untouched and 100% consistent with `.sdk.jsonl`!
     - Every driver-driven queue change (removal on dispatch acceptance, holding on `turn.completed(interrupted|failed)`) goes through this exact same serialized `commitQueueChange` chain so concurrent enqueues and removals NEVER race or lose entries!
   - Broadcast `MSG.SDK_SESSION_QUEUE_CHANGED` to all active subscribers of `session` (checking mobile pairing/eligibility just like `emitLiveEvent`).
   - In `hydrateFromPersistedLines`: replay `kind === "queue.checkpoint"` records; after replaying all lines, if `session.queuedPrompts.length > 0`, set `session.queueHeld = true` so resumed sessions never auto-fire stale prompts.
   - In `buildSnapshot`: include `queuedPrompts` (when non-empty), `queueHeld` (when true), `queueRevision` (when > 0), and `activeSteering` (when `liveSession?.activeSteering === true`). Because queue size is capped at 128 KiB on admission, reserve its exact size in `baseSnapshot` without truncating any prompt text.
   - In `subscribe` delta path: include `queueState: { revision: session.queueRevision, queuedPrompts, queueHeld, activeSteering: session.activeSteering || undefined }`.

3. **Single Drain Scheduler (`scheduleQueueDrain` & `drainNextQueuedPrompt`)**:
   - Eligibility predicate `canAutoDrain(session)`:
     - `!session.closed && !session.ingestionClosed && !this.closingSessionIds.has(session.sessionId)`
     - `session.stoppingCount === 0`
     - `!session.dispatchingPrompt && session.inFlightQueueOp === null`
     - `session.activeTurnId === null`
     - `!session.queueHeld`
     - `session.pendingRequests.size === 0`
     - `session.queuedPrompts.length > 0`
     - `session.queuedPrompts[0].deliveryState !== "uncertain"` (uncertain prompts NEVER auto-drain; user must explicitly Send now, Edit, or Remove!)
   - `scheduleQueueDrain(session)`: if `!canAutoDrain(session) || session.drainScheduled`, return. Set `session.drainScheduled = true` and schedule `queueMicrotask(() => { session.drainScheduled = false; void this.drainNextQueuedPrompt(session); })`.
   - Trigger `scheduleQueueDrain(session)` in 5 places:
     1. `handleDriverEvent` on `turn.completed` with `status === "completed"` (after terminal event + usage + status publish).
     2. `handleDriverEvent` on `request.resolved` when `session.pendingRequests.size === 0 && session.activeTurnId === null`.
     3. Direct `sendPrompt` `finally` block if `session.activeTurnId === null`.
     4. `promoteQueuedPrompt` `finally` block (so if the active turn finished while promotion was in flight, the queue never strands!).
     5. `resumeQueue` (calls `drainNextQueuedPrompt` directly with an existing reservation and `throwOnError: true`).
   - On `turn.completed` with `status === "interrupted" || status === "failed"`: if `session.queuedPrompts.length > 0 && !session.queueHeld`, hold the queue (`queueHeld = true`) and persist + emit `SDK_SESSION_QUEUE_CHANGED`.
   - Inside `drainNextQueuedPrompt(session, opts?: { reservedPromptId?: string; throwOnError?: boolean })`:
     1. If `opts?.reservedPromptId` is NOT passed: re-check `canAutoDrain(session)` synchronously and reserve `head = session.queuedPrompts[0]`, setting `session.inFlightQueueOp = { promptId: head.id, revision: head.revision, kind: "drain", stopGeneration: session.stopGeneration }`.
     2. If `opts?.reservedPromptId` IS passed (from `resumeQueue` / idle `promoteQueuedPrompt`): use the already-acquired reservation (`reservedStopGen = session.inFlightQueueOp.stopGeneration`) for `head = session.queuedPrompts[0]`.
     3. Resolve images: use `session.promptImagesById.get(head.id)` or `await resolveClaimedAttachments(session.sessionId, head.attachments.map(a => a.id))`.
        - On resolution failure (definitive pre-delivery failure): clear `inFlightQueueOp`, leave `head` intact (`deliveryState` unchanged), hold queue via `await commitQueueChange(session, ...)`, and rethrow if `opts?.throwOnError` else `reportSessionError`.
     4. Re-verify synchronously after `await`: same live session instance, not closing, `stoppingCount === 0`, `session.stopGeneration === reservedStopGen`, `activeTurnId === null`, `!queueHeld`, `pendingRequests.size === 0`, and `session.queuedPrompts[0]?.id === head.id && session.queuedPrompts[0]?.revision === head.revision`. If Stop ran (`stopGeneration !== reservedStopGen`), re-hold via `commitQueueChange` and abort; if otherwise invalidated, clear `inFlightQueueOp` and return.
     5. Dispatch: set `session.dispatchingPrompt = true`. Call `await session.handle.sendPrompt(head.text, images)`.
        - Acceptance is tied strictly to THIS `handle.sendPrompt` resolving (never to an unrelated background `turn.started` event!).
        - When `handle.sendPrompt` resolves cleanly: remove `head.id` from `queuedPrompts` & `promptImagesById` via serialized `await commitQueueChange(session, ...)` (persisting removal checkpoint cleanly against any concurrent enqueues).
        - When `handle.sendPrompt` throws `err`:
          - If `err instanceof SdkDefinitivePreDeliveryError`: `head` stays normal queued row (`deliveryState: undefined`), set `queueHeld = true` via `await commitQueueChange(session, ...)`, report/rethrow.
          - Else (uncertain transport/timeout failure): mark `head.deliveryState = "uncertain"`, set `queueHeld = true` via `await commitQueueChange(session, ..., { bypassAdmissionCap: true })`, and report/rethrow with a clear uncertain-delivery message!
        - In `finally`: clear `session.dispatchingPrompt = false` and `session.inFlightQueueOp = null`, then call `scheduleQueueDrain(session)`.

4. **In-flight Stop & Shutdown (`interrupt` & `closeSession`)**:
   - `interrupt`: synchronously increment `session.stoppingCount += 1` AND `session.stopGeneration += 1` BEFORE any `await`. If `session.queuedPrompts.length > 0 && !session.queueHeld`, set `queueHeld = true` and persist + emit `SDK_SESSION_QUEUE_CHANGED`. Decrement `session.stoppingCount -= 1` in `finally`.
   - `closeSession`: set `session.ingestionClosed = true`, `session.drainScheduled = false` before awaiting teardown and the final `sessionQueue` flush barrier.

5. **`sendPrompt` delivery modes**:
   - Capture `entryStopGen = session.stopGeneration` synchronously BEFORE `await claimAttachments(...)`!
   - After `claimAttachments`, synchronously re-verify `requireMutableSession` (same live session), `assertAndBindMobileMutationSync`, and `handle.validatePrompt?.(text, images)`.
   - `canSteerNow(session, text, ignoreReservationForPromptId?)`:
     - `session.activeSteering && typeof session.handle.steerPrompt === "function"`
     - `session.activeTurnId !== null && !session.dispatchingPrompt`
     - `(session.inFlightQueueOp === null || (ignoreReservationForPromptId !== undefined && session.inFlightQueueOp.promptId === ignoreReservationForPromptId))`
     - `session.stoppingCount === 0 && session.pendingRequests.size === 0 && !session.queueHeld && !isSdkSlashCommandPrompt(text)`
   - **Stop-race guard**: if `session.stoppingCount > 0 || session.stopGeneration !== entryStopGen`, force the **Enqueue path** with `queueHeld = true`!
   - **Steer path** (`mode === "steer"` and `canSteerNow(session, text)`):
     - Call `await session.handle.steerPrompt(text, images)`.
     - On `SdkSteerUnsupportedError`: downgrade `activeSteering = false` via `commitQueueChange`, then route into Enqueue (or Start if idle/unheld) and return its disposition.
     - On `SdkDefinitivePreDeliveryError` where `"No active turn to steer"` and now idle/unheld/empty/`stoppingCount === 0`: dispatch as fresh turn (`disposition: "started"`).
     - On uncertain error: enqueue with `deliveryState: "uncertain"` and `queueHeld = true` via `commitQueueChange(..., { bypassAdmissionCap: true })` (so an uncertain steer can always be recorded even if 20 items are already queued!), then rethrow so the user is notified and the prompt is neither lost nor auto-retried!
   - **Enqueue path** (`session.activeTurnId !== null || session.dispatchingPrompt || session.inFlightQueueOp !== null || session.stoppingCount > 0 || session.stopGeneration !== entryStopGen || session.queuedPrompts.length > 0 || session.queueHeld`):
     - `await commitQueueChange(session, (cur) => ({ queuedPrompts: [...cur.queuedPrompts, newPrompt], queueHeld: cur.queueHeld || session.stoppingCount > 0 || session.stopGeneration !== entryStopGen }))` (persists FIRST, then updates live state + `promptImagesById` + broadcasts `SDK_SESSION_QUEUE_CHANGED`).
     - Immediately call `this.scheduleQueueDrain(session)` after `commitQueueChange` succeeds (so if the active turn finished while the enqueue checkpoint was being written, the newly queued prompt never strands!).
     - Return `{ success: true, disposition: "queued", queuedPromptId: id, queueRevision: session.queueRevision }`.
   - **Start immediately path**:
     - Set `session.dispatchingPrompt = true`, call `await session.handle.sendPrompt(text, images)` in `try/finally` (`dispatchingPrompt = false`, then `scheduleQueueDrain(session)`).
     - Return `{ success: true, disposition: "started", queueRevision: session.queueRevision }`.

6. **Queue Mutations (all enforce auth, post-await generation check, reservation BEFORE persistence waits)**:
   - `editQueuedPrompt(sessionId, payload, callerCtx)`:
     - Verify entry exists, not reserved by `inFlightQueueOp`, and `expectedRevision === undefined || entry.revision === expectedRevision`.
     - Capture `initialRevision = entry.revision`.
     - Validate `keepAttachmentIds` are distinct and all exist in `entry.attachments`. Resolve retained attachments via `resolveClaimedAttachments` (authoritative byte sizes from manifests).
     - Validate non-empty (`text.trim().length > 0 || retained.length > 0 || newPendingIds.length > 0`).
     - If `newPendingIds.length > 0`, claim via `claimAttachments(sessionId, newPendingIds, { existingCount: retained.length, existingBytes, existingIds: new Set(retained.map(a => a.id)) })` (enforcing <= 10 count, <= 20 MiB bytes, and canonical ID uniqueness atomically!).
     - Synchronously re-verify: same live session, `assertAndBindMobileMutationSync`, entry still present at `initialRevision`, not reserved, `handle.validatePrompt?.(text, combinedImages)`, and queue bounds.
     - Build updated entry (`text`, `attachments`, `revision: initialRevision + 1`, clearing `deliveryState` since user explicitly reviewed/edited it!).
     - If `payload.promote === true`: acquire reservation `session.inFlightQueueOp = { promptId: payload.promptId, revision: initialRevision + 1, kind: "promote", stopGeneration: session.stopGeneration }` synchronously **BEFORE** `await commitQueueChange(session, ...)` so nothing can race between saving and promoting! Then carry that reservation directly into the promote/start execution (checking `stopGeneration` before dispatch, releasing in `finally` + calling `scheduleQueueDrain(session)`!).
     - Else: `await commitQueueChange(session, ...)`.
   - `removeQueuedPrompt(sessionId, promptId, callerCtx)`:
     - Reject if `inFlightQueueOp?.promptId === promptId`. Remove matching entry; if queue becomes empty, reset `queueHeld = false`. `await commitQueueChange(session, ...)`.
   - `reorderQueuedPrompt(sessionId, promptId, beforePromptId, callerCtx)`:
     - Reject if `promptId` or `beforePromptId` is reserved or missing. Move `promptId` before `beforePromptId` (or to end if `null`). `await commitQueueChange(session, ...)`.
   - `resumeQueue(sessionId, promptId, callerCtx)`:
     - Reject if `session.activeTurnId !== null || session.dispatchingPrompt || session.inFlightQueueOp !== null || session.stoppingCount > 0`.
     - Pick target (`promptId` or `session.queuedPrompts[0]`); if specified and missing, throw.
     - If queue is empty: `await commitQueueChange(session, ...)` with `queueHeld = false` and return.
     - Acquire reservation `session.inFlightQueueOp = { promptId: target.id, revision: target.revision, kind: "drain", stopGeneration: session.stopGeneration }` synchronously **BEFORE** `await commitQueueChange(session, ...)` (moving `target` to index 0, clearing its `deliveryState`, setting `queueHeld = false`).
     - Then `await drainNextQueuedPrompt(session, { reservedPromptId: target.id, throwOnError: true })` (guaranteeing reservation release in `finally` even if `commitQueueChange` fails, and checking `stopGeneration` so Stop during Resume aborts dispatch and re-holds!).
   - `promoteQueuedPrompt(sessionId, promptId, callerCtx)`:
     - Reject if missing or reserved by `inFlightQueueOp`.
     - If idle (`session.activeTurnId === null && !session.dispatchingPrompt && session.stoppingCount === 0`): delegate directly to `resumeQueue(sessionId, promptId, callerCtx)`.
     - Else (running): verify `canSteerNow(session, target.text)`, acquire reservation `session.inFlightQueueOp = { promptId, revision: target.revision, kind: "promote", stopGeneration: session.stopGeneration }` synchronously, and run inside `try { ... } finally { session.inFlightQueueOp = null; this.scheduleQueueDrain(session); }`:
       1. Resolve images from `promptImagesById` or `resolveClaimedAttachments`.
       2. Re-verify synchronously after `await`: same live session, reservation still matches, `session.stopGeneration === reservedStopGen`, and `canSteerNow(session, target.text, promptId)` (passing `ignoreReservationForPromptId: promptId` so it never rejects its own reservation!).
       3. Call `await session.handle.steerPrompt(target.text, images)`.
       4. On success: remove `promptId` from `queuedPrompts` & `promptImagesById` and `await commitQueueChange(session, ...)`.
       5. On `SdkSteerUnsupportedError`: set `activeSteering = false`, keep entry in queue, `await commitQueueChange(session, ...)`, and throw clear message.
       6. On `SdkDefinitivePreDeliveryError`: keep entry in queue (unchanged) and rethrow.
       7. On uncertain error: mark entry `deliveryState: "uncertain"`, set `queueHeld = true`, `await commitQueueChange(session, ..., { bypassAdmissionCap: true })`, and rethrow!

## Tests

- `sdk-session-manager.test.ts`:
  - Enqueue emits `SDK_SESSION_QUEUE_CHANGED` (NOT `SDK_SESSION_EVENT`), persists checkpoint BEFORE mutating state (append failure leaves memory unchanged), enforces 20-item / 128 KiB bounds.
  - Compaction preserves latest queue checkpoint (both non-empty and empty after drain).
  - Auto-drain triggers on `turn.completed(completed)`, on last `request.resolved`, and after `promoteQueuedPrompt` settles when turn finished mid-promotion.
  - `sendPrompt` starting `claimAttachments` before `interrupt()` finishes is held (`stopGeneration` check) and never escapes Stop.
  - Reservation blocks concurrent edit/remove/reorder across async attachment resolution AND across save-and-promote / idle resume persistence waits.
  - Positive rejection (`SdkDefinitivePreDeliveryError`) keeps retryable row + holds queue; uncertain transport failure marks `deliveryState: "uncertain"` + holds queue + never auto-drains; `turn.started` immediately persists removal checkpoint.
  - Edit enforces `MEDIA_LIMITS.maxAttachments` (10), 20 MiB byte cap, canonical ID uniqueness, rejects stale `expectedRevision`, supports atomic `promote: true`, and survives session resume from `att/` manifests.
  - `SDK_SESSION_SUBSCRIBE` delta path includes `queueState`; read-only transcript replay hydrates held queue without mutating disk.
  - `SdkSteerUnsupportedError` downgrades `activeSteering` to `false` and notifies clients.
- `claude-driver.test.ts`: `steerPrompt` pushes `priority: "next"`, attributes frames and `handleResultMessage` carrying steer UUID to active turn, checks `still_queued` against steer UUIDs on interrupt, rejects slash commands, allows `/Users/foo/bar` paths without `client_composed`.
- `codex-driver.test.ts`: `steerPrompt` sends `turn/steer` with `clientUserMessageId`, correlates native echo without overwriting synthetic fallback primary `user_message` or creating duplicates, downgrades on `-32601` / `-32600`.
- `session-sdk.test.ts`: all 5 new RPCs + mobile policy allowlist + mobile eligibility checks.
