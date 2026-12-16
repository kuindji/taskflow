# Section 10a (owner-approved fix, 2026-12-16): read-only transcript for interrupted SDK sessions

**Why:** Section 9 shows a Resume/Close banner for interrupted SDK sessions but no transcript, because `SDK_SESSION_SUBSCRIBE` serves live sessions only. The owner approved a read-only history path, rendered under the banner on desktop (`SdkSessionPane`) and mobile (`WorkspaceScreen`).

**Scope:** read only. No prompts, approvals, config changes, or subscriptions on a non-live session. Resume keeps using `SESSION_RESUME`.

## Wire protocol (`@taskflow/shared`)

- `MSG.SDK_SESSION_TRANSCRIPT = "sdk-session:transcript"`, payload `SdkSessionTranscriptPayload { sessionId }`, response `SdkSessionTranscriptResponse { snapshot: SdkSessionSnapshot }`.
- The snapshot has the same shape and byte budgets as a live one (1 MiB frame, 64 KiB fields, `hasMoreHistory` + `historyCursor`), with `generation: SDK_TRANSCRIPT_GENERATION` (`"transcript"`, never a UUID, so it never matches a live generation), `lastSequence: 0`, `activeTurnId: null`, `pendingRequests: []`, `status: "idle"`.
- `SDK_SESSION_HISTORY_PAGE` and `SDK_SESSION_ITEM_DETAIL` keep their payloads. When the session is not live in `SdkSessionManager`, they are served from the transcript. Cursors are item indexes into the hydrated item list. Hydration is deterministic, so a live session resumed from the same file keeps the same indexes for the older items.
- Additive only; `PROTOCOL_VERSION` stays `3`.

## Backend

1. **State split in `sdk-session-manager.ts`.** Extract `SdkSessionTranscriptState` (sessionId, agentType, status, activeTurnId, turns, items, itemsById, fileSearch maps, unpersistedDeltas, pendingRequests, usage, config, error). `LiveSdkSession extends` it. `applyEventToState`, `applyDeltaToState`, `normalizeUpsertEvent`, and `hydrateFromPersistedLines` take the base type. Snapshot item windowing, history paging, and item-detail slicing move into helpers over the base type, shared by the live and transcript paths (no duplicated budget code).
2. **Lifecycle loader in `session-lifecycle.ts`:** `withSdkTranscript(sessionId, callerCtx, build)` runs entirely inside `sessionQueue.run(sessionId)`, so it serializes with appends, `moveSession`, close (ref + file deletion), and resume commit:
   - `findSession(sessionId)`; reject when missing, `mode !== "sdk"`, or `state === "live"` (a live session must be subscribed).
   - Mobile (`callerCtx.principal === "mobile"`): pairing active (`mobileAuth.isSessionActive`), owner not `master`, `isOwnerActiveForMobile(owner)`, owner not being removed. Same rule as `isSessionMobileEligible` for persisted refs.
   - Stat `<ownerId>--<sessionId>.sdk.jsonl` (new `TaskStore.statSdkSessionLog`) and pass `{ version: "<ownerId>:<size>:<mtimeMs>", readRecords: () => taskStore.readSdkSessionEvents(ownerId, sessionId) }` to `build`.
   - After `build` resolves, mobile only: re-check pairing synchronously and owner eligibility again before returning, still inside the queue.
3. **Manager read API:** `getTranscript(sessionId, callerCtx)` builds the snapshot. `getHistoryPage` / `getItemDetail` fall back to the transcript when no published live session exists. A small cache (max 2 entries, 30 s TTL) keeps hydrated states keyed by `sessionId` + `version`, so paging and chunked detail reads do not re-read a 32 MiB log per call. A changed version (append, compaction, move) misses the cache; `registerLiveSession` and close evict the entry.
4. **Mobile policy:** add `SDK_SESSION_TRANSCRIPT` to `MOBILE_SCOPED_SESSION_WS_TYPES` (the guard's `isSessionMobileEligible` check already accepts persisted SDK refs under an active task/project). The in-queue re-checks above cover moves to `master`, archive, and revocation during the read.
5. **Handler:** `handlers/session.ts` registers `SDK_SESSION_TRANSCRIPT` -> `sdkSessionManager.getTranscript`.

6. **Review fixes (Sol design review, `reviews/impl-10a-design-triage.md`):**
   - Snapshot and history-page helpers reserve a 4 KiB allowance for the WS response envelope (live path too), and `limitBytes` falls back to the default unless it is a finite positive number.
   - The transcript projection settles items still `running` after hydration (unresolved Claude commands) to `failed`, so their retained output opens through item detail. The live state is untouched; resume still reconciles.
   - If the loader rejects because the ref went live during the request and a published live session exists, history/detail requests are served from the live session.

## Client (`@taskflow/session-ui`)

- `SdkSessionState.source: "live" | "transcript"`. `applySnapshotToState` from subscribe sets `"live"`; `runSync` only asks for a delta when the previous state is `"live"`, so a transcript state is always replaced by a full snapshot.
- `loadTranscript(backendId, sessionId, transport, options)`: ignored when a live runtime exists for the key; a per-key token drops stale responses; `subscribe()` invalidates the token so a late transcript never overwrites live state. Errors set `connectionState: "error"` with Retry.
- `SdkSessionView` gains `readOnly?: boolean`: loads via `loadTranscript` instead of `subscribe` (no unsubscribe RPC), hides the composer, the pending-request dock, and inline plan approvals, and shows "Loading transcript…" while loading. Older-history paging and item detail work unchanged. The same component instance handles the interrupted -> live switch: the effect re-runs, subscribes, and the transcript stays on screen until the live snapshot replaces it.

## Hosts

- Desktop `SdkSessionPane`: for `interrupted`/`resuming` tabs render a compact banner (title, text, Resume, Close; same actions and error handling as today) above `<SdkSessionView readOnly … />`. Without a backend id, show only the banner.
- Mobile `WorkspaceScreen`: same layout under the existing interrupted banner, made compact, with `backendId="mobile"`.

## Tests (test-first)

- Backend `sdk-session-manager` / lifecycle: transcript snapshot from a persisted log (items, turns, `interrupted` turn status, budgets and `hasMoreHistory` on a large log); history page and item detail on a non-live session; rejects live, CLI, and missing sessions; mobile rejects `master`, archived task, revoked pairing (including revocation during the read); cache misses after an append.
- Mobile policy: `SDK_SESSION_TRANSCRIPT` allowed only for eligible sessions.
- session-ui store: `loadTranscript` applies a read-only snapshot; a late transcript after `subscribe` is dropped; `subscribe` after transcript requests a full snapshot (no `afterGeneration`).
- `SdkSessionView readOnly`: no composer, no subscribe RPC, transcript items rendered.
- Desktop `SdkSessionPane.test.tsx`: interrupted tab shows banner + transcript from the real WS test server; mobile `WorkspaceScreen` interrupted session shows transcript.

## As built (deviations)

- The client tells a transcript from live state by `generation === SDK_TRANSCRIPT_GENERATION` instead of a separate `source` field; `runSync` never asks for a delta over it.
- The transcript cache has no explicit eviction on close: a closed session's ref is gone, so the loader rejects before the cache is consulted, and entries expire after 30 s. `registerLiveSession` still evicts.
- "Live" for the loader means `publishedLiveGenerations.has(sessionId)`, not the on-disk `state`. Boot reconciliation rewrites stale refs to `interrupted`, and a resume that is still starting keeps serving the transcript until it publishes.
