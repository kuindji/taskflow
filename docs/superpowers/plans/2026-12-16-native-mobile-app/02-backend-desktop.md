# Section 2: Backend and desktop protocol changes

**Goal:** Make the Stage 1 backend fit a native app. Tokens live while used. Pairing codes can be typed, and the QR opens the app. The phone gets only the permissions it uses, sees CLI session status, and can tell whether its protocol is compatible.

**Spec:** "Backend changes", "Desktop", "Connection → Pairing".

## Files

- **Modify:** `packages/backend/src/services/mobile-auth.ts`. Test: `packages/backend/src/services/__tests__/mobile-auth.test.ts`.
- **Modify:** `packages/backend/src/ws/mobile-policy.ts`. Test: `packages/backend/src/ws/mobile-policy.test.ts` (create it if missing, or extend `auth.mobile.test.ts`).
- **Modify:** `packages/backend/src/services/session-lifecycle.ts` (`isSessionVisibleToMobileBroadcast`, ~line 2590; PTY `onExit`, ~line 2220).
- **Modify:** `packages/backend/src/services/tray-state-tracker.ts` (an `onStatusChange` hook) and `packages/backend/src/ws/server.ts` (a broadcast `audience` option).
- **Modify:** `packages/backend/src/handlers/session.ts` (the `SDK_PENDING_REQUESTS_LIST` handler, ~line 316).
- **Modify:** `packages/backend/src/services/sdk/sdk-session-manager.ts` (the three `SDK_PENDING_REQUESTS_CHANGED` broadcasts, ~lines 1838, 1844, 2538, and a `getPendingRequestKinds(principal)` beside `getPendingRequestCounts`, ~line 2277).
- **Create:** `packages/shared/src/utils/pending-kind.ts` and `pending-kind.test.ts`. **Modify:** `packages/shared/src/types/sdk.ts` (`SdkPendingRequestsChangedEvent`, `SdkPendingRequestsListResponse`).
- **Modify:** `packages/backend/src/index.ts`, to pass `trayStateTracker` statuses and `mobileProtocol`.
- **Modify:** `packages/backend/src/handlers/system.ts`. Test: `handlers/system.test.ts`.
- **Modify:** `packages/ui/src/components/settings/sections/MobileAccessSection.tsx`. Test: `MobileAccessSection.test.tsx`.
- **Test:** `packages/backend/tests/session-mobile-cli-status.test.ts` (new; use the `fake-sdk.ts` harness and `FakePtyManager`).

## Interfaces

- **Consumes:**
  - `normalizePairCode`, `formatPairingLink` and `PAIR_CODE_ALPHABET` from `@taskflow/shared` (Section 1)
  - `MOBILE_PROTOCOL_VERSION`, `MOBILE_PROTOCOL_MIN_SUPPORTED` and `SystemInfo.mobileProtocol` (Section 1)
- **Produces, for Section 4 to rely on:**
  - `POST /api/mobile/pair/exchange` accepts `{ code, deviceName }`, where `code` may be in any case and contain spaces or dashes.
  - `MobilePairCreateResponse.url` is a `taskflow://pair?...` link, and `.code` is 8 characters.
  - `SYSTEM_INFO` replies carry `mobileProtocol: { current: 1, minSupported: 1 }`.
  - For a mobile caller, `SDK_PENDING_REQUESTS_LIST.statuses` includes live CLI sessions owned by a task or project, whose status is `working` or `attention`.
  - Mobile receives `SESSION_STATUS` and `SESSION_EXITED` broadcasts for those CLI sessions, including the status changes the tray tracker derives from terminal output and its attention timeout. The desktop's own traffic is unchanged.
  - `THEMES_LIST` is allowed for mobile.
  - Each `SDK_PENDING_REQUESTS_CHANGED` payload carries `kind?: SdkPendingAttentionKind`, the oldest open request's kind (absent when `count` is 0). A broadcast caused by a request opening also carries `openedKind` and `openedRequestId`, that new request's kind and id. `SDK_PENDING_REQUESTS_LIST` carries `kinds?: Record<sessionId, SdkPendingAttentionKind>`. All are optional, so the desktop is unaffected.

```ts
// packages/shared/src/utils/pending-kind.ts
export type SdkPendingAttentionKind = "approval" | "question" | "plan";
// The kind of the oldest pending request (insertion order): user_input -> "question",
// approval with requestKind "plan" -> "plan", any other approval -> "approval". Empty -> null.
export function summarizePendingKind(requests: Iterable<SdkPendingRequest>): SdkPendingAttentionKind | null;
export function pendingKindOf(request: SdkPendingRequest): SdkPendingAttentionKind; // the per-request rule summarizePendingKind uses
```

## Tasks

### Task 1: Sliding token life

- [ ] **Step 1: Write the tests** in `mobile-auth.test.ts`, with an injectable `now`:
  - A token paired at `t0` and verified at `t0 + 80 d`, then at `t0 + 160 d`, then at `t0 + 240 d`, verifies each time. After each verification `expiresAt` equals that verification time + 90 d.
  - A token left unused from `t0` is rejected at `t0 + 90 d + 1 ms`, and its record is pruned.
  - After `flush()`, the stored file has the slid `expiresAt` for a token verified more than `LAST_SEEN_PERSIST_INTERVAL_MS` after the last persist.
  - **A busy open socket:** a token authenticated once at `t0`, then only `isSessionActive(id)` called (as every mobile WS request does, `index.ts` ~line 223) at `t0 + 80 d` and `t0 + 160 d`, is still active at `t0 + 160 d`.
  - A revoked token stays inactive whatever `isSessionActive` is called with.
- [ ] **Step 2:** Run `bun test packages/backend/src/services/__tests__/mobile-auth.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Add a private `touch(record, nowMs)` that sets `lastSeenAt`, sets `expiresAt = new Date(nowMs + MOBILE_SESSION_TTL_MS).toISOString()`, and persists on the existing `LAST_SEEN_PERSIST_INTERVAL_MS` throttle. Call it in `verifyBearerToken` where `lastSeenAt` is set today (~line 310), and in `isSessionActive` after its expiry check passes. Expiry is always checked before renewal. The response's `expiresAt` uses the new value.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5: Commit:** `feat(backend): mobile tokens expire 90 days after last use`.

### Task 2: Typeable codes and the app link

- [ ] **Step 1: Write the tests.**
  - `createPairingCode("https://studio.tail4c21.ts.net")` returns a `code` matching `/^[0-9A-HJKMNP-TV-Z]{8}$/`, and `url === formatPairingLink(origin, code)`.
  - `exchangeCode(" " + code.slice(0,4).toLowerCase() + "-" + code.slice(4) + " ", "iPhone")` succeeds, and a second exchange of the same code fails with `invalid-code`.
  - The existing tests still pass: rate limit (10 per minute), 5-minute expiry, the 256-character cap.
- [ ] **Step 2:** Run them. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - Generate the code with `crypto.randomInt` over `PAIR_CODE_ALPHABET`, 8 characters. Regenerate if its hash is already pending.
  - Hash `normalizePairCode(code)` on both create and exchange.
  - Build the URL with `formatPairingLink`.
  - The 256-character cap applies to the raw input, before normalising.
- [ ] **Step 4:** Run them. Expected: PASS. `grep -rn "/mobile/pair#" packages/backend --include=*.ts` prints nothing. (The desktop fixtures still hold it until Task 5.)
- [ ] **Step 5: Commit:** `feat(backend): 8-character pairing codes and a taskflow:// pairing link`.

### Task 3: Mobile allowlist and CLI status

- [ ] **Step 1: Write the tests.**
  - **Policy:**
    - For a mobile principal, `GIT_STAGE`, `GIT_UNSTAGE`, `GIT_COMMIT`, `GIT_PUSH`, `GIT_DIFF_FILE` and `GIT_DIFF_FILE_CONTENT` are rejected with `MobilePolicyForbiddenError`.
    - `THEMES_LIST` and `GIT_STATUS` are allowed.
  - **`session-mobile-cli-status.test.ts`:**
    - A live PTY session owned by task `t1` is visible to the mobile broadcast filter for `SESSION_STATUS`.
    - Tracker-derived broadcasts (output activity, the inactivity timeout, the publication catch-up) carry `source: "activity"`; the hook-driven status route's broadcasts don't. Add the optional `source?: "activity"` to the `SESSION_STATUS` payload type.
    - **Real paths, with a mobile subscriber and a local one on the test server:**
      - PTY output on an agent session (`supportsActivity`) → the mobile client gets `SESSION_STATUS { status: "working", mode: "cli" }`; the local client gets no new `SESSION_STATUS` from it.
      - The tracker's attention timeout (short `activityTimeoutMs` in the test) → mobile gets `attention`.
      - The PTY exits → mobile gets `SESSION_EXITED`, even though the PTY manager already dropped the session when `onExit` runs (`pty-manager.ts` ~line 308).
    - A PTY master session isn't.
    - A PTY session whose task is being removed isn't.
    - `SDK_PENDING_REQUESTS_LIST` called by a mobile principal returns `statuses[ptyId] === "attention"` after the status route sets it, and omits idle PTY sessions.
    - A local principal's response is unchanged.
    - `SESSION_RESUME`, `SESSION_CLOSE` and `SDK_SESSION_PROMPT` on that PTY id are still forbidden for mobile, so `isSessionMobileEligible` is unchanged.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - Edit the sets in `mobile-policy.ts`.
  - In `isSessionVisibleToMobileBroadcast`, add a PTY branch: `ptyManager.has(sessionId)`, an owner that is a task or project (not master), and the owner not being removed.
  - **Exit:** in the PTY `onExit` path, check eligibility with the owner still known and add the id to `exitingMobileEligibleSessionIds` before `SESSION_EXITED` is broadcast, as the SDK path does; remove it afterwards.
  - **Status:** give `TrayStateTracker` an optional `onStatusChange(sessionId, status)` that fires only on real transitions (activity → `working`, timeout → `attention`, and the `set*` methods). Session lifecycle forwards PTY transitions as `SESSION_STATUS { sessionId, status, mode: "cli" }` with the new broadcast option `{ audience: "mobile" }`, which `ws/server.ts` delivers only to mobile clients. The hook-driven status route keeps broadcasting to everyone, as today.
  - **Publication catch-up:** output can arrive before the owner is published, when the filter still drops the transition. Right after the owner is published (where `initializing` is broadcast today, ~line 2416, which stays as is), also send mobile the tracker's current status for that session if it's `working` or `attention`. Test: PTY output before publication, then publication → mobile gets `working`; then the attention timeout → mobile gets `attention`.
  - In the pending-list handler, merge `trayStateTracker.getSessionStatus(id)` for live PTY sessions with such owners, mobile caller only. Drop `"idle"`. Pass a `getCliStatuses(): Record<string, SessionStatus>` dependency from `index.ts`, built by `sessionLifecycle` from live PTY owners, so the handler doesn't reach into the PTY manager.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5: Commit:** `feat(backend): mobile reads CLI session status and themes, loses git writes`.

### Task 3b: The kind of pending request

The approved sidebar says "needs approval", "has a question" or "plan ready" for sessions the phone isn't subscribed to, and the global pending event carries only a count.

- [ ] **Step 1: Write the tests.**
  - `pending-kind.test.ts`: an empty list → `null`; `[user_input]` → `"question"`; `[approval requestKind "plan"]` → `"plan"`; `[approval "command", user_input]` → `"approval"` (the oldest wins).
  - In `sdk-session-manager.test.ts`: opening a plan approval broadcasts `{ sessionId, count: 1, kind: "plan", openedKind: "plan", openedRequestId: <its requestId> }`; opening a question while an approval is still open broadcasts `{ count: 2, kind: "approval", openedKind: "question" }`; resolving one broadcasts the new count and kind with no `openedKind`; resolving the last broadcasts `{ sessionId, count: 0 }` with no `kind`; `getPendingRequestKinds("mobile")` follows the same eligibility filter as `getPendingRequestCounts("mobile")`.
- [ ] **Step 2:** Run them. Expected: FAIL.
- [ ] **Step 3: Implement.** Add the optional fields to the two shared types. Compute `kind` with `summarizePendingKind(session.pendingRequests.values())` at each broadcast. Add `kinds` to the pending-list handler's reply.
- [ ] **Step 4:** Run them. Expected: PASS.
- [ ] **Step 5: Commit:** `feat(backend): pending-request broadcasts say what kind of answer is needed`.

### Task 3c: Task creation survives a lost reply

`TASK_CREATE` persists the task and may start its worktree before replying, so a phone that loses the reply (a Wi-Fi handoff) and submits again creates a second task. Session launch already has `launchId` dedupe; tasks get the same.

- [ ] **Step 1: Write the tests** in `handlers/task.test.ts` (create it beside the handler tests if missing):
  - Two `TASK_CREATE` calls with the same `createId` and payload → one task in the store, one `createWorktree` call, and both replies carry the same task.
  - The same `createId` with a different title → rejected with "This launchId was already used for a different request" (the helper's message; keep it).
  - No `createId` → behaviour unchanged.
  - **Replay returns current state:** the first call's worktree setup completes (a fake `createWorktree` that updates the stored task) before the second call with the same `createId`. The second reply is the task as stored now (worktree ready), not the first reply's pending snapshot.
- [ ] **Step 2:** Run them. Expected: FAIL.
- [ ] **Step 3: Implement.** In the `TASK_CREATE` handler (`handlers/task.ts` ~line 113), wrap creation in a `createLaunchDedupe<Task>({ ttlMs: 10 * 60_000, maxEntries: 200 })` from `services/launch-dedupe.ts`, keyed by `createId`, fingerprinted by `JSON.stringify([projectId, parentId, title, description, worktree, initCommand])`. Same validation as `launchId` (non-empty string, the same maximum length). The dedupe identifies the task; the reply to a replay re-reads it from the store (`store.getTask(id)`), so it reflects worktree progress made meanwhile.
- [ ] **Step 4:** Run them. Expected: PASS.
- [ ] **Step 5: Commit:** `feat(backend): task creation is idempotent per createId`.

### Task 4: Mobile protocol in `SYSTEM_INFO`

- [ ] **Step 1: Write the test.** In `system.test.ts`, the `SYSTEM_INFO` reply includes `mobileProtocol: { current: MOBILE_PROTOCOL_VERSION, minSupported: MOBILE_PROTOCOL_MIN_SUPPORTED }`.
- [ ] **Step 2:** Run it. Expected: FAIL.
- [ ] **Step 3: Implement.** Add `mobileProtocol` to `SystemHandlerDeps` and pass it from `index.ts`.
- [ ] **Step 4:** Run it. Expected: PASS.
- [ ] **Step 5: Commit:** `feat(backend): report the mobile protocol window in SYSTEM_INFO`.

### Task 5: Settings → Mobile Access

- [ ] **Step 1: Write the tests** in `MobileAccessSection.test.tsx`:
  - With a pairing `{ code: "AB12CD34", url: "taskflow://pair?host=…&code=AB12CD34" }`, the QR is built from `url`.
  - The text shows `AB12-CD34` and the host `studio.tail4c21.ts.net`.
  - The helper copy reads "Scan with the Taskflow app, or type the address and code."
  - No text mentions "web app", "browser" or "/mobile".
- [ ] **Step 2:** Run it from the repo root on its own. Expected: FAIL.
- [ ] **Step 3: Implement** the copy and the code and host display. Format the code as `code.slice(0, 4) + "-" + code.slice(4)`, with no new export. The device list and its "Last seen" stay as they are.
- [ ] **Step 4: Verify.**
  - The test passes.
  - `bun run typecheck` and `bun run lint` pass.
  - `grep -rn "/mobile/pair#" packages --include=*.ts --include=*.tsx | grep -v node_modules` prints nothing.
- [ ] **Step 5: Commit:** `feat(ui): mobile access shows the app link, code and host`.

## Done when

- Backend and UI tests pass, run one file at a time for UI.
- The handoff notes the exact `MobilePairCreateResponse` shape and the CLI-status dependency name.
