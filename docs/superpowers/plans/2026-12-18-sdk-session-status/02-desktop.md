# Section 2: Desktop UI

**Goal:** The desktop shows an SDK session with pending requests as **input** (its own dot). It clears an SDK session's attention by visiting its unseen outcome while the session's pane is really on screen, and it drops statuses sent as `null`. CLI tabs behave as before.

Read `../2026-12-18-sdk-session-status.md` (Global Constraints) and the "Wire contract" in `01-backend.md` first.

## Files

- Create `packages/ui/src/stores/sdk-session-visits.ts`, the visit sender.
- Modify `packages/ui/src/components/workspace/SdkSessionPane.tsx` (~56-63). Register the session only while both of these hold:
  - it is mounted with a live session (not interrupted or resuming);
  - the session-ui store's `connectionState` for that session is `"ready"` (`packages/session-ui/src/store/sdk-session-store.ts:34`), so the conversation is actually showing, not "Connecting…" or an error.

  A `useEffect` keyed on those conditions calls `registerRenderedSdkSession(backendId, sessionId)` and returns its disposer. Only the active tab of a rendered pane mounts this component, a right pane renders only while the split is open, and `ArchivedTaskView` replaces the workspace.
- Modify `packages/ui/src/stores/session-store.ts`:
  - Add `sdkOutcomes: Record<string, string>` (sessionId → unseen outcome id) to the store, so status and outcome change in one `set`.
  - `setSessionStatus` gains an optional third argument, `outcome?: string | null`. For `null` it deletes the outcome entry, for `undefined` it leaves the entry alone, and otherwise it sets the id.
  - `fetchPendingRequests` (~458-533) replaces that backend's SDK outcomes from `response.outcomes` in the same `set` as the statuses.
  - `getTaskStatus` (~535-549) uses `displaySessionStatus` per tab, plus `aggregateDisplayStatus`.
  - `setActiveTab` (~415) stays unchanged (CLI only).
- Modify `packages/ui/src/stores/session-subscriptions.ts`:
  - In the `SESSION_STATUS` handler (~164-180), `status === null` deletes the entry. It passes `payload.outcome` through only when the key is present.
  - `syncTrayState` (~82-104): input counts as `attention`. Its value is already `attention` on the wire, so only check that the aggregate stays right.
  - Auto-switch on task/project activation (~322-376): pick the first input tab (SDK with pending > 0), else the first `attention` tab. Fold the three copies of that loop into one helper in this file, `switchToStatusTab(sessionStore, workspaceKey)`.
  - Call `initSdkSessionVisits(store)` from `initSessionSubscriptions`.
- Modify `packages/ui/src/components/ui/status-dot.tsx` to accept `DisplaySessionStatus`, with `"input"` rendered as `bg-info` and no pulse.
- Modify the callers to pass the display status: `components/workspace/TabItem.tsx` (~61, ~95), `components/sidebar/SessionBadge.tsx:13`, `components/sidebar/ProjectGroup.tsx` (~133-170; use `aggregateDisplayStatus`). Each already reads, or can read, `pendingRequestsBySession[sessionId]?.count`, and the tab's `sessionMode`.
- Tests:
  - `packages/ui/src/stores/sdk-session-visits.test.ts` (new)
  - `packages/ui/src/stores/session-sync.sdk.test.ts`
  - `packages/ui/src/stores/session-subscriptions.test.ts`
  - `packages/ui/src/components/workspace/SdkSessionPane.test.tsx`
  - `packages/ui/src/components/workspace/TabItem.test.tsx`

## Interfaces

**Consumes:** the Section 1 wire contract, plus `displaySessionStatus`, `aggregateDisplayStatus` and `DisplaySessionStatus` from `@taskflow/shared` (Section 1 Task 1).

**Produces:**
- `initSdkSessionVisits(store: SessionStoreApi): () => void`.
- `registerRenderedSdkSession(backendId: string, sessionId: string): () => void`.

## Visit sender rules

The module keeps:
- `rendered`: sessionId → `{ backendId, count }`;
- `sent`: a `Set` of `${backendId}:${sessionId}:${outcome}` covering in-flight and already-sent visits.

`sweep()` checks:
1. It does nothing unless the window is really focused, and nothing while any blocking overlay is open.
   - Focus is the module's own flag. Seed it at init from `document.hasFocus() && document.visibilityState === "visible"`, and update it from `onWindowFocusChanged`. Don't change `session-helpers.ts`'s `windowFocused`, so CLI inactivity handling stays as it is.
   - The overlay check is `overlayRects().length > 0` from `packages/ui/src/lib/overlay-registry.ts`. Dialogs such as Settings and New Task register there while their full-window overlay covers the workspace.
2. For each rendered session, it reads `sdkOutcomes[sessionId]`. If there is none, it skips the session: nothing is unseen, or the backend is older.
3. It skips the session if its key is already in `sent`. The backend is always `rendered.backendId`, which the pane gets from `useWorkspaceBackend()`, the confirmed ID. Don't use `sessionBackendOf` here: it can hold a provisional ID from before attach confirmation.
4. When a `SESSION_STATUS` with `outcome: null` (or `status: null`) arrives for a session, the module evicts that session's keys from `sent`. If a stale list then brings back an outcome this renderer already visited, viewing the tab sends the corrective visit again.
5. It adds the key to `sent` and sends `sendRequest(backendId, MSG.SDK_SESSION_VISIT, { sessionId, outcome })`. On rejection it removes the key, which allows one retry at the next readiness point (see below). On success it does nothing: the backend's status event updates the store.

Neither the client nor the reply clears the status locally.

`sweep()` runs:
- on registration;
- on every store change to `sessionStatus` or `sdkOutcomes`;
- on window focus gain (hook into `onWindowFocusChanged`);
- on `subscribeOverlays` changes;
- on `onBackendReady(backendId)`, after first dropping that backend's keys from `sent`, so a reconnect retries an unchanged outcome and corrects a stale list.

A `registerBackendReset("sdk-session-visits", …)` entry drops that backend's `sent` keys.

**Known limitation (accepted):** a pending-list reply that arrives after a newer live clear can bring back a stale `attention` on a tab that isn't on screen. This list-versus-live ordering already exists today. The dot corrects itself the next time the tab is viewed: the clear evicts the `sent` key, and the backend answers a visit for an already-seen outcome with a fresh snapshot. It also corrects on the next `onBackendReady`.

## Tasks

### Task 1: Display status, null status, precedence

- [ ] Write the failing tests:
  - `session-sync.sdk.test.ts`:
    - `SESSION_STATUS {status: null, outcome: null}` removes both entries.
    - `{status: "attention", outcome: "o1"}` stores both.
    - `fetchPendingRequests` without a tracked SDK session drops it, and seeds `sdkOutcomes`.
  - `getTaskStatus` with an SDK tab that has pending > 0 gives `"input"`.
  - `TabItem.test.tsx`: an SDK tab with pending > 0 renders the `bg-info` dot.
  - Task activation switches to the input tab before an `attention` tab.
- [ ] Run each file on its own from the repo root. They should FAIL.
- [ ] Implement.
- [ ] Re-run. They should PASS. The test "setActiveTab preserves SDK attention" (~:276) keeps passing.
- [ ] Commit (`feat(ui): show SDK input status and accept cleared SDK statuses`).

### Task 2: Visit sender

- [ ] Write the failing tests in `sdk-session-visits.test.ts`. Mock `sendRequest` and the focus helpers the way `session-subscriptions.test.ts` does.
  - A rendered session with outcome `o1` gets one visit with `o1`, and its status stays until a `SESSION_STATUS` event clears it.
  - No visit goes out when the session isn't rendered or has no outcome.
  - With the window unfocused there's no visit. After focus is gained, the visit goes out.
  - While an overlay is registered there's no visit. Unregistering it (Settings or New Task closing) sends it.
  - With the focus seed false (a reload in an unfocused window), there's no visit until focus is gained.
  - Outcome `o1` gets no second visit after later status changes. A new outcome `o2` does get one.
  - A rejected visit for `o1` is retried once on `onBackendReady`, and not on ordinary store changes.
  - An already-sent `o1` resurrected by a stale list is sent again after `onBackendReady`.
  - "Turn finishes while viewed": `working` → `{attention, o2}` on a rendered session sends the visit in the same tick.
  - "Clear, then stale list, then view": the `o1` visit is sent, a `{status: null, outcome: null}` event arrives, then a list brings back `{attention, o1}`. The next sweep sends `o1` again, without any `onBackendReady`.
  - "Older backend": events and lists with no `outcome` or `outcomes` show input from the pending counts, and the module sends zero visits.
  - `SdkSessionPane.test.tsx`: a live pane registers only once `connectionState` is `"ready"`, and unregisters on unmount or on an error. An interrupted pane never registers.
- [ ] Run them. They should FAIL.
- [ ] Implement `sdk-session-visits.ts`, the pane registration, the focus seed and the wiring.
- [ ] Run the touched files, each on its own. They should PASS. Then run `bun run --cwd packages/ui typecheck` and `bunx oxlint packages/ui/src/stores packages/ui/src/components`.
- [ ] Commit (`feat(ui): viewing an SDK session marks its outcome seen`).
- [ ] Get a Sol review of this section's commits. Verify each finding, fix it, and update `handoff.md`.
