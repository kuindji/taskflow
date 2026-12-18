# Section 3: mobile-core and the Expo app

**Goal:** The phone shows an SDK session with pending requests as **input**, with a label naming what's waiting. It clears attention by visiting the unseen outcome while the session is visible and the app is in the foreground, and it drops statuses sent as `null`.

Read `../2026-12-18-sdk-session-status.md` (Global Constraints), and in `01-backend.md` the "Wire contract" and the `display-status` helpers, first.

## Files

- Modify `packages/mobile-core/src/mobile-store.ts`:
  - Add the state `sessionOutcomes: Record<string, string>`.
  - In `applySessionStatusEvent` (~258-268):
    - `payload.status === null` → `omitKey(sessionStatuses, sessionId)`.
    - When the `outcome` key is present, `null` deletes the outcome and a string sets it.
    - `SESSION_EXITED` also drops the outcome.
  - Seed `sessionOutcomes` from `response.outcomes` in the pending-list seeding (~394-425), then replay the buffered events over it, the same way `statuses` is seeded.
- Modify `packages/mobile/src/lib/alert-detector.ts`. In `onStatus` (~229-283), a `null` status deletes the map entry and cancels that session's settle timer. Update the fake store in `alert-detector.test.ts` (~:73) to delete on `null`, as the real store now does.
- Modify `packages/mobile/src/lib/sidebar-model.ts`:
  - `PillStatus = DisplaySessionStatus | "idle"`.
  - `buildPills` (~73-100) computes `displaySessionStatus(sessionStatuses[id], mode, pending) ?? "idle"`. Interrupted sessions stay `idle`.
  - `aggregateStatus` (~134-145) uses `aggregateDisplayStatus`.
  - `sessionRowLabel` (~314-327):
    - `input` → "needs approval" / "has a question" / "plan ready" by `pendingKind`, or "needs input" when there is no kind. These are all `warning`.
    - `attention` → "your turn", `muted`, unchanged, so `cliActivityLabel` (which delegates here) is unchanged.
  - `aggregateStatusLabel` (~370-375): `input` → "needs input".
- Modify `packages/mobile/src/lib/workspace-selection.ts:174`: the fallback picks the first `input` pill, otherwise the first `attention` pill.
- Modify `packages/mobile/src/sidebar/StatusDot.tsx` (~36-77):
  - accept `PillStatus`;
  - `input` → `theme.info`, no pulse;
  - update the doc comment.
- Create `packages/mobile/src/lib/session-visit.ts`, holding the pure decision.
- Create `packages/mobile/src/session/use-session-visit.ts`, holding the hook.
- Modify `packages/mobile/src/lib/connection-controller.ts` and `packages/mobile/src/connection/useConnection.ts` (and its provider) to expose `readyEpoch`.
- Modify `packages/mobile/src/session/SessionScreen.tsx` (~151+). Add a new optional prop `obscured?: boolean` and call the hook.
- Modify `packages/mobile/src/workspace/WorkspacePane.tsx` (~55-60) to pass `obscured` through.
- Modify `packages/mobile/src/navigation/HomeSplit.tsx` (~280-320) to pass `obscured={newTaskOpen || newSessionWorkspace !== null}`.
- Tests:
  - `packages/mobile-core/src/mobile-store.test.ts`
  - `packages/mobile/src/lib/session-visit.test.ts` (new)
  - `packages/mobile/src/lib/sidebar-model.test.ts`
  - `packages/mobile/src/lib/workspace-selection.test.ts`
  - `packages/mobile/src/lib/alert-detector.test.ts`

## Interfaces

**Consumes:** the Section 1 wire contract, plus `displaySessionStatus`, `aggregateDisplayStatus` and `DisplaySessionStatus` from `@taskflow/shared` (Section 1 Task 1).

**Produces:** `shouldVisitSession` in `lib/session-visit.ts`:

```ts
shouldVisitSession(input: {
    outcome: string | undefined;
    mode: "sdk" | "cli";
    state: "live" | "interrupted" | "resuming";
    screenFocused: boolean;
    appActive: boolean;
    obscured: boolean;
    connected: boolean;
    chatReady: boolean;
}): boolean
```

It is true only when all of these hold: a live SDK session, a known unseen `outcome`, a focused screen that is not obscured, the app active, and a connection.

**Produces:** `useSessionVisit(args: { transport; sessionId; mode; state; obscured }): void`.
- It reads `useMobileStore((s) => s.sessionOutcomes[sessionId])`.
- It reads the connection with `useConnection()`.

## Hook rules

- `screenFocused` comes from `useIsFocused()` (`@react-navigation/native`).
  - On iPhone, the `Session` stack screen is focused while it is on top.
  - On iPad, the session renders inside Home's `WorkspacePane`, which mounts only the selected tab's `SessionScreen`.
- `chatReady` is true only when `resolveSessionView(...)` (`lib/session-view.ts`) returns `"chat"` and the session-ui store's `connectionState` is `"ready"`. A "Loading…", starting or error view must not visit.
- `appActive` is `AppState` `"active"`, kept current with an `AppState.addEventListener("change", …)` subscription.
- `connected` and the epoch come from a new `readyEpoch: number` on the connection context (`useConnection()`).
  - In `connection-controller.ts` (~310), the controller increments it each time it sets `l.gateOpen = true`.
  - It is 0 while the gate is closed: set it to 0 at ~289, where `gateOpen = false`.
  - `connected` means `readyEpoch > 0`.
- When `shouldVisitSession` is true, send `transport.sendRequest(MSG.SDK_SESSION_VISIT, { sessionId, outcome })`. Send it once per `${readyEpoch}:${outcome}`, tracked in a ref.
  - On rejection, keep the key; the next epoch retries.
  - Never clear anything locally. The backend's `SESSION_STATUS` updates the store.

## Tasks

### Task 1: Store, labels, dots, selection, alerts

- [ ] Write the failing tests:
  - `mobile-store.test.ts`:
    - `SESSION_STATUS {status: null, outcome: null}` removes both.
    - `{status: "attention", outcome: "o1"}` stores both.
    - an event without an `outcome` key leaves the outcome alone.
    - list seeding fills `sessionOutcomes`, and a buffered event replayed after the list wins.
  - `sidebar-model.test.ts`:
    - an SDK pill with `attention` and pending 1 has status `input`, and its label comes from `pendingKind`.
    - `input` with no kind reads "needs input".
    - `attention` with no pending reads "your turn", `muted`.
    - a CLI pill with `attention` is unchanged, and so is `cliActivityLabel`.
    - "Older backend": a store fed without `outcome`/`outcomes` still derives `input` from the pending count.
    - `aggregateStatus` of `[working, input]` is `input`.
  - `workspace-selection.test.ts`: an `input` pill wins over an earlier `attention` pill.
  - `alert-detector.test.ts`:
    - `working → attention` with nothing pending still alerts "waiting".
    - a `null` status after `attention` cancels the settle and alerts nothing.
- [ ] Run each file on its own. They should FAIL.
- [ ] Implement.
- [ ] Re-run. They should PASS.
- [ ] Commit (`feat(mobile): show SDK input status separately`).

### Task 2: Visit hook

- [ ] Write the failing tests in `session-visit.test.ts`:
  - all conditions met → true.
  - each single flip → false: cli, interrupted, no outcome, unfocused, obscured, background, disconnected, chat not ready.
- [ ] Run them. They should FAIL.
- [ ] Implement `session-visit.ts` and `use-session-visit.ts`, and wire them into SessionScreen, WorkspacePane and HomeSplit.
- [ ] Re-run. They should PASS. Then run `bun run --cwd packages/mobile typecheck`, `bun run --cwd packages/mobile-core typecheck` and `bunx oxlint packages/mobile packages/mobile-core`.
- [ ] Write a controller test in the existing controller test file next to `connection-controller.ts`:
  - `readyEpoch` is 0 during the handshake.
  - It becomes 1 after the gate opens.
  - It goes back to 0 and then to 2 across a reconnect.
- [ ] Commit (`feat(mobile): viewing an SDK session marks its outcome seen`).

### Task 3: Simulator check (one iPad simulator, shut it down afterwards)

- [ ] Start a dev backend sandbox from this branch. The Stage 3 handoff "Facts" give the setup: real `HOME`, `TASKFLOW_CONFIG_DIR=<scratch>`, `TASKFLOW_DEV=1 TASKFLOW_DEV_PORT=<port>`. Boot one iPad simulator, install the dev app with the `packages/mobile` scripts, and pair it.
- [ ] Start an SDK Claude session in a project over the WS API. Drive the simulator with the T3 device tools (`device_open`, then the agent-device command it returns), and check these:
  1. A turn finishes while another workspace is selected. The row reads "your turn" with an amber dot.
  2. Select the workspace with the session as the active tab. The dot clears within a second.
  3. A turn finishes while a different tab of that workspace is active. The dot stays until you switch to it.
  4. With the session's tab active, open the New Task sheet and let a turn finish. The dot stays until the sheet closes.
  5. Raise an approval request (use a permission mode that asks). The row reads "needs approval" with an `info` dot. Viewing doesn't clear it; approving does.
  6. Background the app, let a turn finish, and bring the app back to the foreground on that session. The dot clears after foregrounding.
- [ ] Save screenshots to the session scratchpad and record the results in `handoff.md`. Shut down the simulator, stop the sandbox, and delete the build artefacts the check produced.
- [ ] Get a Sol review of this section's commits. Verify each finding, fix it, and update `handoff.md`.
