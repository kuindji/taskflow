# Section 1: Shared types and backend

**Goal:** The backend tracks each SDK session's *unseen outcome* (a finished turn or an error that nobody has viewed) under an opaque id. It publishes that id with every SDK status, accepts `SDK_SESSION_VISIT` for a specific id, and stops reporting `attention` for idle sessions whose outcome was seen. The wire status vocabulary does not change. `input` is a display status that clients derive from the pending-request count they already receive.

Read `../2026-12-18-sdk-session-status.md` (Global Constraints) first.

## Wire contract

This is the only contract Sections 2 and 3 rely on.

**`SESSION_STATUS` for SDK sessions:** `{ sessionId, status: SessionStatus | null, mode: "sdk", outcome: string | null }`.
- `status` keeps today's legacy meaning. A pending request is `"attention"` and a turn is `"working"`. Before the first prompt it is `"initializing"`. `null` is new and means "no status": the client drops the entry. Older clients already treat a falsy status as a clear (desktop) or show it as idle (mobile), which is correct.
- `outcome` is the id of the current **unseen** outcome, or `null` when none is unseen. It is always present on this backend's SDK broadcasts. When a client sees no `outcome` key, the backend is older and the client must not send visits.

**`SDK_PENDING_REQUESTS_LIST` reply:**
- It gains `outcomes?: Record<sessionId, string>`, holding only sessions with an unseen outcome.
- Its SDK `statuses` entries omit sessions whose status is `null`. The CLI statuses merged in for mobile (handlers/session.ts:301-313) don't change.

**`MSG.SDK_SESSION_VISIT`** (`"sdk-session:visit"`):
- Payload `SdkSessionVisitPayload { sessionId: string; outcome: string }`. The reply is `{ ok: true }`. It carries no state.
- Whatever the outcome, `visit` ends by sending the requesting client the session's current `SESSION_STATUS`, plus a `SDK_PENDING_REQUESTS_CHANGED` with the current count and kind (count 0 included). It goes through `deps.sendToClient`, so it stays ordered with broadcasts on that socket. A visit for a stale id therefore still corrects that client's view.
- Unknown, closing, ineligible or not-live sessions get the usual error reply.

**`SDK_PENDING_REQUESTS_CHANGED`:** unchanged.

## Files

- Modify `packages/shared/src/types/ws.ts:230-236`: `SessionStatusEvent.status: SessionStatus | null`, plus `outcome?: string | null`. **`SessionStatus` itself stays unchanged.**
- Create `packages/shared/src/utils/display-status.ts`, export it from the shared index, and test it in `display-status.test.ts`. Sections 2 and 3 render with it.
  - `type DisplaySessionStatus = SessionStatus | "input"`.
  - `displaySessionStatus(status: SessionStatus | undefined, mode: "sdk" | "cli" | undefined, pendingCount: number): DisplaySessionStatus | undefined` returns `"input"` when `mode === "sdk"` and `pendingCount > 0`. Otherwise it returns `status`.
  - `aggregateDisplayStatus(statuses: Iterable<DisplaySessionStatus | undefined>): DisplaySessionStatus | undefined` uses the precedence `input` > `attention` > `working` > `initializing`.
- Modify `packages/shared/src/constants.ts` (~130-144): add `SDK_SESSION_VISIT: "sdk-session:visit"`.
- Modify `packages/shared/src/types/sdk.ts`:
  - add `SdkSessionVisitPayload` beside `SdkSessionInterruptPayload` (~341);
  - add `outcomes?` on `SdkPendingRequestsListResponse` (~391).
- Modify `packages/backend/src/services/sdk/sdk-session-manager.ts`:
  - Live session state (~85-100): add `unseenOutcomeId: string | null`, `lastBroadcast: { status: SessionStatus | null; outcome: string | null } | undefined`, and `statusPublished: boolean`.
  - `getGlobalSessionStatus` (~949): new derivation (below), return type `SessionStatus | null`.
  - New `getUnseenOutcomeId(sessionId): string | null`.
  - `getGlobalSessionStatuses` (~2324): skip `null`. New `getUnseenOutcomes(principal)`, with the same filtering.
  - `applyEventToState` (~1464): the outcome transitions below, skipped while `replaying`. Hydration leaves `unseenOutcomeId = null`.
  - `updateStatusAndPendingBroadcasts` (~1829): replace the per-event status branches with one call, `publishStatus(session)`. The `SDK_PENDING_REQUESTS_CHANGED` broadcasts stay as they are.
  - New private `enterClosing(session)`. It is called from every place that cancels requests for teardown: `markClosing` (~2543), `stopSession`'s `runStop` (~2607), and the other `cancelPendingRequests` call sites at ~2800 and ~2863 when they are teardown paths. Check each one. `enterClosing` sets `statusPublished = false` and `unseenOutcomeId = null`, sets the tray to `null`, and, only if the session had been published, broadcasts `SESSION_STATUS { status: null, outcome: null }`. Transcript events keep being ingested and persisted. `publishStatus` returns early while `statusPublished` is false or the session is closing.
  - New `async visit(sessionId: string, outcome: string, ctx: ClientContext): Promise<{ ok: true }>`.
  - New `publishInitialStatus(sessionId)`. Only the lifecycle's first publication calls it. It sets `statusPublished = true`, records `lastBroadcast`, sets the tray from the derived pair (so startup events replayed before publication still light the tray), and broadcasts the status and the pending summary.
  - New `publishCurrentStatus(sessionId, target: "all" | { clientId: string })`. It returns early unless the session is still the same live entry, published, and not closing. It always sends the status and the pending summary (no dedupe) and records `lastBroadcast`. It never sets `statusPublished`.
  - Pending broadcasts (`SDK_PENDING_REQUESTS_CHANGED`) from `updateStatusAndPendingBroadcasts` are skipped for closing sessions, except the teardown `count: 0` sent by `cancelPendingRequests`.
- Modify `packages/backend/src/services/tray-state-tracker.ts:3`: declare `type TrayState = "working" | "attention" | null` explicitly. The manager maps the derived status to the tray with `status === "initializing" ? null : status`.
- Modify `packages/backend/src/services/session-lifecycle.ts`:
  - At the SDK publish broadcast (~1996-2003), call `sdkSessionManager.publishInitialStatus(sessionId)`.
  - In `moveSession` (~3319), next to `broadcastCurrentCliStatus(sessionId)`, call `sdkSessionManager?.publishCurrentStatus(sessionId, "all")` for live SDK sessions. A move out of master makes the session visible to mobile again, which missed its transitions, including a pending count dropping to 0.
  - In `moveQueued` (~3235), reject a move of an SDK session for which `sdkSessionManager.isClosing(sessionId)` is true, with the error a dead session gets. A closing session must not re-enter mobile view.
- Modify `packages/backend/src/handlers/session.ts`:
  - register `SDK_SESSION_VISIT` (template: the `SDK_SESSION_INTERRUPT` handler, ~268-272);
  - add `outcomes` to the `SDK_PENDING_REQUESTS_LIST` reply.
- Modify `packages/backend/src/ws/mobile-policy.ts:44-57`: add `SDK_SESSION_VISIT` to `MOBILE_SCOPED_SESSION_WS_TYPES`.
- Tests:
  - `packages/backend/src/services/sdk/__tests__/sdk-session-manager.test.ts`
  - `packages/backend/src/handlers/__tests__/session-sdk.test.ts`
  - `packages/backend/src/ws/mobile-policy.test.ts`
  - `packages/backend/src/ws/auth.mobile.test.ts`
  - `packages/backend/src/services/__tests__/tray-state-tracker.test.ts`

## Derivation

```text
getGlobalSessionStatus(id): SessionStatus | null
  not live / unpublished                        -> "initializing"   // unchanged
  pendingRequests.size > 0                      -> "attention"      // clients show it as input
  activeTurnId !== null || status === "working" -> "working"
  unseenOutcomeId !== null                      -> "attention"
  turns.length === 0 && status !== "error"      -> "initializing"   // unchanged: before the first prompt
  otherwise                                     -> null
```

**Outcome transitions** (non-replay only):

| Event | Effect on `unseenOutcomeId` |
|---|---|
| `turn.started` | `null` (a new turn supersedes the old outcome) |
| `turn.completed` with `SdkTurnStatus` `"completed"` or `"failed"` | `newOutcomeId()` |
| `turn.completed` with `"interrupted"` (a user stop; t3code skips these too) | unchanged |
| `session.status` `"error"` or `"attention"` | `newOutcomeId()` (a repeated error gets a new id) |
| `visit(outcome)` with `outcome === unseenOutcomeId` | `null` |

`newOutcomeId()` returns `crypto.randomUUID()`. It is unique across generations, so a visit aimed at an old generation never matches the resumed one.

`publishStatus(session)` runs after each of those events and after a matching visit:
1. Compute `{ status, outcome }`.
2. Return early if neither differs from `lastBroadcast`. An outcome change alone is published, even while the status stays `"attention"`, so a visible client can acknowledge a completion that lands under a pending request.
3. Store the new pair in `lastBroadcast`.
4. Set the tray.
5. Broadcast `SESSION_STATUS { sessionId, status, mode: "sdk", outcome }`.

`visit(sessionId, outcome, ctx)`:
1. Require a live, non-closing entry.
2. If the caller is mobile, `await assertMobileReadEligible(sessionId, ctx)`.
3. Require that the **same entry object** is still live and not closing. Otherwise throw what `interrupt` throws.
4. If `outcome === unseenOutcomeId`, set it to `null` and call `publishStatus`.
5. Call `publishCurrentStatus(sessionId, { clientId: ctx.clientId })`.
6. Return `{ ok: true }`.

Answering a request gets no special rule. The answering client has the session on screen, so it has already visited any outcome that landed under `input`.

## Tasks

### Task 1: Types, constant, tray vocabulary

- [ ] Write `display-status.test.ts`: SDK with pending > 0 → `"input"`; CLI with pending > 0 keeps its status; SDK with pending 0 keeps its status; `[working, input]` → `input`; `[working, attention]` → `attention`; empty → `undefined`. Run it (FAIL), implement, run it (PASS).
- [ ] Make the other shared changes and the explicit `TrayState`.
- [ ] Run `bun run --cwd packages/shared typecheck` and `bun run --cwd packages/backend typecheck`. Fix only backend and shared errors; record any others in `handoff.md`.

### Task 2: Outcome tracking and publication

- [ ] Write failing tests in `sdk-session-manager.test.ts`, in a new block `describe("SDK status and unseen outcome")` that uses the file's fake-driver harness. Assert the broadcast payloads, `getGlobalSessionStatus`, `getUnseenOutcomeId` and the tray:
  - `turn.completed` (completed) with nothing pending gives `"attention"` with a non-null `outcome`. A second completed turn gives a different `outcome`.
  - "Repeated error": two `session.status` error events give two broadcasts, both `"attention"`, with different outcomes.
  - "Completion under input": `turn.completed` while a request is pending broadcasts `{status: "attention", outcome: X}` (the outcome changed even though the status didn't). An agent-side `request.resolved` then keeps `{ "attention", X }`.
  - `turn.completed` with status `"interrupted"` gives `null` status and `null` outcome.
  - Two deltas mid-turn produce exactly one `"working"` broadcast.
  - A resumed session (initialRecords with a completed turn) has status `null` and no outcome. `getGlobalSessionStatuses()` and `getUnseenOutcomes()` leave it out, and its publish broadcast is `{status: null, outcome: null}`.
  - "Closing clears": a pending request followed by `markClosing` broadcasts `{status: null, outcome: null}` and sets the tray to `null`. A late `turn.completed` after that broadcasts nothing.
  - "Owner drain clears": the same through `stopSession`, with a driver whose close throws. The `null` broadcast still goes out and nothing follows it.
  - "Unpublished rollback is silent": closing a session that was never published broadcasts nothing.
  - "Move snapshot after close": a `publishCurrentStatus(id, "all")` for a closing session sends nothing.
  - Startup approval: the tray is `"attention"` after `publishInitialStatus`.
  - Keep the `reportSessionError` fixture's immediate publication when `requirePublish` is omitted.
  - Update the `getGlobalSessionStatuses` assertions (~:3882) and the startup-approval test (`session-sdk.test.ts` ~:2234). It keeps `"attention"` for the pending approval, keeps its no-stray-`initializing` check, and now asserts `outcome` is present.
- [ ] Run `bun test packages/backend/src/services/sdk/__tests__/sdk-session-manager.test.ts`. The tests should FAIL.
- [ ] Implement the derivation, transitions, `publishStatus`, `publishCurrentStatus`, `enterClosing`, the lifecycle publish and move calls, and `getUnseenOutcomes` with its list field.
- [ ] Re-run that file. It should PASS. Also run `bun test packages/backend/src/services/__tests__/tray-state-tracker.test.ts packages/backend/tests/handlers/session.test.ts packages/backend/src/handlers/__tests__/session-sdk.test.ts`.
- [ ] Commit (`feat(backend): track unseen SDK outcomes and clear idle SDK status`).

### Task 3: `SDK_SESSION_VISIT`

- [ ] Write failing manager tests:
  - A visit with the current outcome broadcasts `{status: null, outcome: null}` to everyone. The requester also gets its own status and pending snapshot. The tray goes `null`.
  - "Stale visit": a visit for outcome X after outcome Y has landed changes nothing for others. The requester gets `{ "attention", Y }`.
  - "Visit after resume": an old-generation outcome id sent to the resumed session doesn't match, changes nothing, and replies with a snapshot.
  - "Replaced during await": hold `assertMobileReadEligible` on a deferred promise, replace the live entry, then release it. The visit rejects.
  - A visit with outcome X while a request is pending ("completion under input") broadcasts `{ "attention", null }`. The later `request.resolved` gives `null`.
  - `reportSessionError` (~:1862) keeps its `"attention"` expectation. A visit with its outcome clears it, and `getGlobalSessionStatuses()` then leaves it out.
  - A visit on an unknown or closing session throws.
- [ ] Write a failing mixed-version test in `session-sdk.test.ts`. A legacy-style recipient, which checks only `status`, sees `"attention"` plus pending count 1 for an approval, then `null` after the answered turn's outcome is visited. No wire `"input"` ever appears.
- [ ] Write failing tests in `session-sdk.test.ts` / `auth.mobile.test.ts`: an eligible mobile visit succeeds and an ineligible one is rejected. Follow the nearest interrupt test. `mobile-policy.test.ts`: `SDK_SESSION_VISIT` is allowed for mobile and requires `sessionId`.
- [ ] Write a failing test in `auth.mobile.test.ts` with real local and mobile recipients:
  1. A project SDK session gets an approval request. Mobile sees count 1.
  2. Move the session to master and answer it. Mobile receives nothing.
  3. Move it back. Mobile receives the current status and `SDK_PENDING_REQUESTS_CHANGED { count: 0 }`.


Also add a test in the same file. Hold a driver close on a deferred, start closing the session, then move it: the move is rejected and mobile receives nothing.

**Known limitation (accepted):** if an owner drain fails partway, because a driver's close threw while a task archive or project removal was underway, a phone can keep showing a cancelled request until its next reconnect reloads the list. A failed teardown already leaves the session in a broken state that needs the owner's attention, and recovering across the nested owner fences would add complexity out of proportion to that case.
- [ ] Run them. They should FAIL.
- [ ] Implement `visit`, the handler and the policy entry.
- [ ] Run until they PASS. Then run `bun run --cwd packages/backend typecheck` and `bunx oxlint packages/backend packages/shared`.
- [ ] Commit (`feat(backend): SDK_SESSION_VISIT marks an SDK outcome seen`).
- [ ] Get a Sol review of this section's commits (codex-review skill, `--base <sha before Section 1>`). Verify each finding, fix it, and update `handoff.md`.
