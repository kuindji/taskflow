# Section 1: Shared mobile core, session-ui core, PWA removal

**Goal:** Move every piece of the PWA's client logic that the native app reuses into `@taskflow/mobile-core`, make it platform-neutral, expose a DOM-free `@taskflow/session-ui/core`, then delete the PWA and everything that built or served it.

**Spec:** "Packages", "What exists today" (PWA client logic, session store), "Backend changes → Remove the PWA surface".

## Files

- **Create `packages/mobile-core/`:**
  - `package.json` (`@taskflow/mobile-core`, `"type": "module"`, `exports: { ".": "./src/index.ts" }`, deps `@taskflow/shared`, `@taskflow/session-ui`, `zustand`, and a `"typecheck": "tsc --noEmit"` script like the other workspaces, with `typescript` as a dev dependency at the version `packages/session-ui` declares: bun's isolated linker doesn't expose the root's)
  - `tsconfig.json` (extends `../../tsconfig.base.json`, `lib: ["ES2022"]`, **no DOM**, `types: ["bun"]`)
  - `src/index.ts`
- **Move with `git mv` into `packages/mobile-core/src/`, so history follows:**
  - `packages/mobile/src/lib/mobile-client.ts` and `.test.ts`
  - `src/store/mobile-store.ts`
  - `src/lib/session-launch.ts`
  - `src/lib/agent-options.ts`
  - `src/lib/sdk-session-cache.ts` and `.test.ts`
- **Create in `packages/mobile-core/src/`:**
  - `lifecycle.ts`
  - `pairing.ts` and `pairing.test.ts`
  - `protocol.ts` and `protocol.test.ts`
  - `task-launch-flow.ts` and `task-launch-flow.test.ts`
  - `mobile-store.test.ts`
- **Create in `packages/session-ui/src/`:** `core.ts`, `timeline/segments.ts`, `timeline/segments.test.ts`.
- **Modify in `packages/session-ui/`:**
  - `package.json` (add `"./core": "./src/core.ts"` to `exports`)
  - `src/index.ts` (re-export `./core`)
  - `src/components/SdkTimeline.tsx` (import the helpers from `../timeline/segments`)
  - `src/components/SdkComposer.tsx` (use the shared `FORCE_STOP_AFTER_MS`)
- **Modify in `packages/shared/src/`:** `constants.ts` (mobile protocol constants), `types/system.ts` (`mobileProtocol?`), `utils/pairing.ts` (new; shared code normaliser and link formatter), and its index export.
- **Delete:** the rest of `packages/mobile/`: `src/`, `public/`, `dist/`, `index.html`, `vite.config.ts`, `tsconfig.json`, `package.json`.
- **Delete:** `packages/backend/src/ws/mobile-static.ts` and its call sites in `ws/server.ts` (lines ~262 and ~319), `getMobileDir` in `index.ts:229`, `config.mobileDir` (`config.ts:225`), and the `mobile-public` GET branch in `ws/auth.ts` (`isMobilePublicRequest` keeps only the pair-exchange POST). Update their tests.
- **Modify:** drop the PWA URL. `formatTailscaleAuthorityInfo` (`services/tailscale-serve.ts` ~line 146) builds `url = origin + "/mobile/"`; remove `url` from `TailscaleAuthority` and from `MobileAccessStatus` (`packages/shared/src/types/mobile.ts`) and from every status producer in `tailscale-serve.ts` (~lines 508, 867, 1051, 1281). `MobileAccessSection.tsx` (~line 303) shows and copies `status.origin` instead. Update `services/__tests__/tailscale-serve.test.ts` (~line 189). The readiness probe hits `/` and is unaffected.
- **Modify, to remove `build:mobile`:**
  - root `package.json`: the `dev:mobile` and `build:mobile` scripts, every `&& bun run build:mobile` in the `build`, `package`, `dist*` and `release*` scripts, and the leading `bun run build:mobile && ` of `dist:win:all`
  - `electron/package.json`: every `bun run --cwd .. build:mobile &&` prefix, and the `../packages/mobile/dist → mobile` entry in `build.extraResources`; keep `THIRD_PARTY_LICENSES.md`
  - `electron/src/backend-manager.ts`: the `TASKFLOW_MOBILE_DIR` env
- **Modify `.oxlintrc.json`:** replace the `packages/mobile/src/**` globs with `packages/mobile-core/src/**` (no browser env).

## Interfaces

**Produces (`@taskflow/mobile-core`):**

```ts
export interface MobileTarget { origin: string; token: string }
export type LifecycleSignal = "foreground-long" | "foreground-probe" | "background" | "network-changed";
export interface LifecycleSource { subscribe(listener: (signal: LifecycleSignal) => void): () => void }
export type MobileConnectionStatus = "connecting" | "connected" | "reconnecting" | "unauthorized"; // unchanged
export interface MobileClientOptions {
    target: MobileTarget;
    createWebSocket: (url: string, protocols: string[]) => MobileWebSocketLike;
    fetch: FetchLike;
    lifecycle?: LifecycleSource;
    onUnauthorized?: () => void; // called once when the token is revoked (401 / 4401)
    heartbeatIntervalMs?: number; heartbeatTimeoutMs?: number; requestTimeoutMs?: number;
    authProbeTimeoutMs?: number; schedule?: (run: () => void, delayMs: number) => () => void; random?: () => number;
}
export class MobileClient implements SdkTransport {
    constructor(options: MobileClientOptions);
    connect(): void; close(): void; retry(): void; getStatus(): MobileConnectionStatus;
    onStatusChange(listener: (status: MobileConnectionStatus) => void): () => void;
    sendRequest<TRes>(type: string, payload: unknown): Promise<TRes>;
    subscribeEvents(handler: (event: WsEvent) => void): () => void;
    onReconnect(handler: () => void): () => void;
    logout(): Promise<void>;
}
export function buildMobileWsUrl(origin: string): string; // "https://h:p" -> "wss://h:p/"
export function exchangeMobilePairCode(origin: string, code: string, deviceName: string, fetch: FetchLike): Promise<PairExchangeResult>;
// PairExchangeResult unchanged. Sends with `redirect: "manual"`: any 3xx, or an opaque-redirect response, is a failure, so the code is never
// forwarded. Section 4 passes `expo/fetch`, which honours `redirect`, and proves on the simulator that a redirect target gets no request.
export const HANDSHAKE_TIMEOUT_MS = 10_000; // a socket that neither opens nor closes in this time is retired
export function parseMachineAddress(input: string, opts?: { allowLoopbackHttp?: boolean }): string | null;
// The one validator for every way an address arrives (link, scan, manual field). Returns a canonical origin "https://<host>[:port]".
// Accepts "host", "host:port", "https://host[:port]" with an optional trailing "/". Host must end in ".ts.net" (Tailscale MagicDNS), lower-cased.
// Rejects userinfo, any path other than "/", query, fragment, and http — except http://127.0.0.1|localhost[:port] when allowLoopbackHttp (dev builds, simulator).
export function parsePairingLink(input: string, opts?: { allowLoopbackHttp?: boolean }): { origin: string; code: string } | null; // host param goes through parseMachineAddress
export type MobileProtocolVerdict = "ok" | "update-suggested" | "app-outdated" | "backend-outdated";
export function checkMobileProtocol(info: SystemInfo, appVersion: number): MobileProtocolVerdict;
export type TaskLaunchFlowState = /* the PWA's PendingFlowState phases, plus { phase: "create-failed"; input: TaskLaunchInput; createId: string; error: string } */;
export interface TaskLaunchInput { projectId: string; title: string; description: string; worktree: boolean; agentType: SdkAgentType | null }
export interface TaskLaunchFlow {
    getState(): TaskLaunchFlowState;
    subscribe(listener: (state: TaskLaunchFlowState) => void): () => void;
    start(input: TaskLaunchInput): Promise<void>;
    useMainCheckout(): Promise<void>;    // worktree-failed -> disabling-worktree -> main-checkout-ready
    startInMainCheckout(): Promise<void>; // explicit tap only
    retryLaunch(): Promise<void>;         // reuses the failed state's launchId
    retryCreate(): Promise<void>;         // create-failed only: resends TASK_CREATE with the same createId
    cancel(): void;                       // bumps the run id; late results are dropped
}
export function createTaskLaunchFlow(deps: {
    transport: SdkTransport;
    upsertTask: (task: Task) => void;
    onOpened: (taskId: string, sessionId?: string) => void;
}): TaskLaunchFlow;
export { useMobileStore, type MobileStoreState } from "./mobile-store";
export { launchSdkSession, newLaunchId } from "./session-launch";
export { forgetExitedSdkSession, mobileBackendId } from "./sdk-session-cache";
// mobileBackendId(machineId) = `mobile:${machineId}`; replaces the constant MOBILE_BACKEND_ID so session-store keys never cross machines.
// forgetExitedSdkSession(event, backendId) takes the active machine's id.
export { getInstalledSdkAgents, fetchAgentModels, buildComposerConfigOptions } from "./agent-options"; // plus the label maps the app imports
```

**Produces (`@taskflow/shared`):**

- `MOBILE_PROTOCOL_VERSION = 1` and `MOBILE_PROTOCOL_MIN_SUPPORTED = 1` in `constants.ts`
- `SystemInfo.mobileProtocol?: { current: number; minSupported: number }`
- In `utils/pairing.ts`:
  - `normalizePairCode(input: string): string` uppercases, then drops whitespace and `-`
  - `formatPairingLink(origin: string, code: string): string` returns `taskflow://pair?host=<encodeURIComponent(origin)>&code=<code>`
  - `PAIR_CODE_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"` (Crockford)

**Produces (`@taskflow/session-ui/core`):**

- `useSdkSessionStore`, `makeSdkSessionKey`, `SDK_ITEM_DETAIL_CHUNK_LIMIT`, and the store types
- all of `types.ts`
- `splitMarkdownBlocks`
- `buildTimelineSegments(itemOrder: readonly string[], itemKinds: readonly (SdkTurnItem["kind"] | undefined)[]): TimelineSegment[]`
- `isWorkLogKind`, `isItemActive`, `describeWorkItemPreview`, `TimelineSegment`
- `FORCE_STOP_AFTER_MS = 10_000`

`core.ts` must not import any `.tsx` file, `react-dom`, `radix-ui`, `katex` or CSS.

## Tasks

### Task 1: `@taskflow/session-ui/core` and shared timeline helpers

- [ ] **Step 1: Write `packages/session-ui/src/timeline/segments.test.ts`.**
  - `buildTimelineSegments(["a","b","c","d"], ["assistant_message","command_execution","file_change","assistant_message"])` equals `[{type:"item",itemId:"a"}, {type:"work_group",groupKey:"work:b",itemIds:["b","c"],hasFollowingAssistant:true,isTrailing:false}, {type:"item",itemId:"d"}]`.
  - A trailing work group has `isTrailing: true` and `hasFollowingAssistant: false`.
  - Empty ids are skipped.
- [ ] **Step 2:** Run `bun test packages/session-ui/src/timeline`. Expected: FAIL (module missing).
- [ ] **Step 3: Extract the helpers.** Move `isWorkLogKind`, `isToolItem`, `isItemActive`, `describeWorkItemPreview`, the `TimelineSegment` type and `buildTimelineSegments` verbatim from `SdkTimeline.tsx` into `timeline/segments.ts` (exported), and import them back. Rename `DEFAULT_FORCE_STOP_DELAY_MS` in `SdkComposer.tsx` to the exported `FORCE_STOP_AFTER_MS` in `timeline/segments.ts`; it's the one shared constant module.
- [ ] **Step 4: Expose the core.** Create `core.ts` with the exports listed above. Add `"./core"` to `package.json` `exports`. Have `index.ts` re-export `./core` instead of duplicating names.
- [ ] **Step 5: Verify.**
  - `bun test packages/session-ui` passes.
  - Run the desktop's `SdkSessionPane.test.tsx` from the repo root on its own; it passes.
  - `bun run typecheck` passes.
  - `grep -E "tsx|react-dom|radix|katex|\.css" packages/session-ui/src/core.ts packages/session-ui/src/timeline/segments.ts packages/session-ui/src/store/sdk-session-store.ts` prints nothing.
- [ ] **Step 6: Commit:** `refactor(session-ui): expose a DOM-free core with shared timeline helpers`.

### Task 2: `@taskflow/mobile-core` with a target-based client

- [ ] **Step 1: Create the package and move the files.**
  - Create the package files and `git mv` the files listed above.
  - Point imports at `@taskflow/session-ui/core`.
  - The PWA's remaining UI (`src/App.tsx`, `src/screens/`, `src/components/`, `src/main.tsx` and their tests) stops compiling once its libraries move. Delete it in this task; Task 5 reads `NewTaskSheet.tsx` and `NewTaskWorktree.test.tsx` with `git show eac4827b:<path>`. Task 6 removes the rest of the package and its wiring.
  - Run `bun install`. This needs the temporary `.worktrees/@kuindji` symlink from the old handoff's facts; remove it afterwards and restore the pen-icons entry in `node_modules/.bun` if it gets touched.
- [ ] **Step 2: Rewrite `mobile-client.test.ts` to the new options. Keep every existing scenario:**
  - The client connects to `wss://studio.ts.net/`, built from `target.origin = "https://studio.ts.net"`, with protocols `["taskflow", "taskflow.mobile.<token>"]`.
  - A `4401` close calls `onUnauthorized` exactly once and does not retry.
  - A 401 probe marks the client unauthorized. A 403 probe or a `1012` close keeps retrying.
  - The heartbeat timeout retires the socket at 10 s.
  - A `"foreground-long"` signal restarts a stuck attempt immediately.
  - A `"foreground-probe"` signal sends one `SYSTEM_INFO` and resets the backoff.
  - A `"network-changed"` signal retires the current socket and reconnects.
  - `"background"` stops heartbeats until the next foreground signal.
  - **New:** a pending `sendRequest` rejects with `Error("connection lost")` when its socket is retired. It is not silently resent.
  - **New (stalled handshake):** a fake socket that emits neither `open` nor `close`:
    - is retired after `HANDSHAKE_TIMEOUT_MS`, and a new attempt starts
    - a `"foreground-long"` or `"network-changed"` signal during the stall retires it at once and dials again, without waiting for the deadline
    - a late `open` from the retired socket changes nothing (status stays with the new attempt)
  - **New:** with `target.origin = "https://studio.tail4c21.ts.net:8443"`, the auth probe fetches exactly `https://studio.tail4c21.ts.net:8443/api/mobile/auth/status` and `logout()` posts to `https://studio.tail4c21.ts.net:8443/api/mobile/auth/logout`, both with `Authorization: Bearer <token>`. The PWA used bare paths (`mobile-client.ts` ~lines 350 and 596), which only work in a browser.
  - Remove the localStorage, `location` and `visibilitychange` assertions.
- [ ] **Step 3:** Run `bun test packages/mobile-core/src/mobile-client.test.ts`. Expected: FAIL.
- [ ] **Step 4: Refactor `MobileClient` to `MobileClientOptions`.**
  - Delete `defaultStorage`, `defaultDocument`, `defaultWindow`, `defaultLocation`, `defaultCreateWebSocket`, `defaultFetch` and `extractPairCodeFromHash`.
  - The token comes only from `target`. `logout()` posts `/api/mobile/auth/logout` with `Authorization: Bearer <token>` (5 s timeout) and then calls `onUnauthorized`.
  - Map lifecycle signals to the existing wake paths: `foreground-long` → the old `visibilitychange` wake, `foreground-probe` → heartbeat now plus a backoff reset, `network-changed` → retire the socket.
  - **A long wake doesn't trust an open socket.** On `foreground-long` with a socket that reports open, set the status to `reconnecting` and send `SYSTEM_INFO` with `FOREGROUND_PROBE_TIMEOUT_MS = 3_000`. A reply → `connected`. No reply in time → retire the socket and redial, with the same client (scope and stores kept). Test: an open fake socket that stops answering, then `foreground-long` → `reconnecting` at once, a new dial after 3 s, and `connected` once the new socket answers.
  - **Every attempt settles.** Today `teardownSocketOnly` nulls the handlers of an attempt still in flight, so its promise never settles and `createReconnectPolicy`'s `running` stays true; `retryNow()` then only sets `wake`. Arm a `HANDSHAKE_TIMEOUT_MS` timer per attempt. Make retiring a socket settle its attempt with `false`. `foreground-long`, `network-changed` and an explicit `retry()` retire a socket that hasn't opened, then call `retryNow()`. `retry()` never resets `hasConnectedBefore`, so the next open is reported through `onReconnect`. `createReconnectPolicy` clears `needed` after a successful dial and `retryNow()` is a no-op while it's false, and retiring detaches the close handler: so retiring an **open** socket (on `network-changed`) must call the policy's `start()` before `retryNow()`. Test with the real policy: open → `network-changed` → a fake socket that never emits close → a new dial starts. Test: `retry()` after a stall → a new socket, and its open fires `onReconnect` once.
  - Rename `MOBILE_BACKEND_ID` to `mobileBackendId(machineId)` in `sdk-session-cache.ts` and give `forgetExitedSdkSession` a `backendId` parameter.
- [ ] **Step 5:** Run the test. Expected: PASS.
- [ ] **Step 6: Commit:** `refactor(mobile-core): move the PWA client logic into a platform-neutral package`.

### Task 3: Pairing helpers

- [ ] **Step 1: Write the tests.**
  - `packages/shared/src/utils/pairing.test.ts`:
    - `normalizePairCode(" ab12-cd34 ")` is `"AB12CD34"`.
    - `formatPairingLink("https://studio.tail4c21.ts.net:8443", "AB12CD34")` is `"taskflow://pair?host=https%3A%2F%2Fstudio.tail4c21.ts.net%3A8443&code=AB12CD34"`.
  - `packages/mobile-core/src/pairing.test.ts`:
    - `parsePairingLink` of that link gives `{ origin: "https://studio.tail4c21.ts.net:8443", code: "AB12CD34" }`.
    - A trailing slash in `host` is dropped.
    - The code is normalised.
    - A link that isn't `taskflow:` returns `null`, and so does a missing code.
    - `host=http://studio.ts.net` returns `null`.
    - `host=http://127.0.0.1:18799` returns `null` by default, and `{ origin: "http://127.0.0.1:18799", … }` with `{ allowLoopbackHttp: true }`.
    - `parseMachineAddress`: `"Studio.tail4c21.ts.net"` → `"https://studio.tail4c21.ts.net"`; `"studio.tail4c21.ts.net:8443/"` → `"https://studio.tail4c21.ts.net:8443"`; `null` for `"https://evil.example.com"`, `"https://user@studio.tail4c21.ts.net"`, `"https://studio.tail4c21.ts.net/x"`, `"https://studio.tail4c21.ts.net?a=1"`, `"https://studio.tail4c21.ts.net#c"`, `"http://studio.tail4c21.ts.net"`.
    - `exchangeMobilePairCode` passes `redirect: "manual"` to fetch, and a `307` or an opaque-redirect response → failure.
    - `exchangeMobilePairCode` posts `{ code, deviceName }` to `<origin>/api/mobile/pair/exchange` and maps 200, 401 and 429 to the existing `PairExchangeResult` variants.
- [ ] **Step 2:** Run both test files. Expected: FAIL.
- [ ] **Step 3: Implement** `utils/pairing.ts` and `pairing.ts` with the signatures above. Move `exchangeMobilePairCode` out of `mobile-client.ts` into `pairing.ts`.
- [ ] **Step 4:** Run both test files. Expected: PASS.
- [ ] **Step 5: Commit:** `feat(mobile-core): pairing link and code helpers`.

### Task 4: Mobile protocol window

- [ ] **Step 1: Write `protocol.test.ts`,** with `MIN = MOBILE_PROTOCOL_MIN_SUPPORTED` and `V = MOBILE_PROTOCOL_VERSION`:
  - `mobileProtocol` absent → `"backend-outdated"`.
  - `{current: V, minSupported: MIN}` with app `V` → `"ok"`.
  - `{current: V+1, minSupported: MIN}` with app `V` → `"update-suggested"`.
  - `{current: V+2, minSupported: V+1}` with app `V` → `"app-outdated"`.
  - `{current: V-1, minSupported: 1}` with app `V` → `"backend-outdated"`, because the backend can't serve what this app needs.
- [ ] **Step 2:** Run it. Expected: FAIL.
- [ ] **Step 3: Implement** `checkMobileProtocol`. Add the constants and the optional `SystemInfo.mobileProtocol` field in `@taskflow/shared`.
- [ ] **Step 4:** Run it. Expected: PASS.
- [ ] **Step 5: Commit:** `feat(mobile-core): mobile protocol compatibility window`.

### Task 5: Task launch flow controller and store tests

- [ ] **Step 1: Write `task-launch-flow.test.ts`.** Use a fake `SdkTransport` that records requests and can emit events. Port the scenarios from the PWA's `NewTaskWorktree.test.tsx`, minus the DOM:
  - `start` subscribes to events **before** sending `TASK_CREATE`. A `TASK_UPDATED` for the new task that arrives before the create reply is buffered and applied.
  - `worktree: false` launches straight away.
  - With a pending worktree, the state is `waiting-worktree` until an update reports it ready, then `launching-session`, then `onOpened(taskId, sessionId)`.
  - A failed worktree → `worktree-failed`. Then `useMainCheckout()` sends `TASK_DISABLE_FAILED_WORKTREE` → `main-checkout-ready`, and **no** session launches until `startInMainCheckout()`.
  - A failed launch → `session-launch-failed` with a `launchId`. `retryLaunch()` sends `SESSION_CREATE` with the **same** `launchId`.
  - **Lost create reply:** `start()` sends `TASK_CREATE` with a `createId` (`newLaunchId()`). If the request rejects (connection lost), the state is `create-failed` and keeps that `createId`; `retryCreate()` sends `TASK_CREATE` again with the **same** `createId` and the same input. Editing the input and calling `start()` again uses a new `createId`. Add the optional `createId?: string` to `TaskCreatePayload` in `@taskflow/shared`; the backend honours it from Section 2 Task 3c.
  - On reconnect while waiting, the flow refetches `TASK_LIST` and re-evaluates the task.
  - `cancel()` drops late replies; the state stays `idle`.
  - `agentType: null` opens the task without a session.
- [ ] **Step 2: Write `mobile-store.test.ts`.**
  - `reset()` empties every collection and sets `initialLoaded` to false.
  - `applyEvent` with `SESSION_STATUS` for an id with no SDK record still stores the status, which the CLI pills need.
  - `SESSION_EXITED` removes both the status and the pending count.
- [ ] **Step 3:** Run both. Expected: FAIL.
- [ ] **Step 4: Implement** `createTaskLaunchFlow` by lifting the `NewTaskSheet.tsx` logic (lines ~160–330) out of React state into the controller. The run-id guard, the buffering and the reconnect refetch carry over. Adjust `mobile-store.ts` only if a store test fails.
- [ ] **Step 5:** Run them. Expected: PASS.
- [ ] **Step 6: Commit:** `feat(mobile-core): framework-free task launch flow`.

### Task 6: Remove the PWA and its serving and build wiring

- [ ] **Step 1: Update the backend tests.**
  - In `ws/auth.mobile.test.ts` and `ws/server.test.ts`, assert that `GET /mobile/` on the active Tailscale host is now rejected: `{ ok: false, reason: "credential" }` without a token.
  - `POST /api/mobile/pair/exchange` stays `mobile-public`.
  - Delete the mobile-static tests.
- [ ] **Step 2:** Run `bun test packages/backend/src/ws`. Expected: FAIL.
- [ ] **Step 3: Delete the PWA surface.** Remove the files and wiring listed in **Files**: the remaining PWA package, `mobile-static.ts` and its call sites, `config.mobileDir`, the `TASKFLOW_MOBILE_DIR` env, the `build:mobile` script hops, the `extraResources` entry and the oxlint globs.
- [ ] **Step 4: Verify.**
  - `bun test packages/backend` passes. Timing-sensitive watcher tests may flake under load; rerun them alone.
  - `bun test packages/mobile-core` passes, and `bun run --cwd packages/mobile-core typecheck` passes.
  - `bun run typecheck`, `bun run lint` and `bun run build` all pass.
  - Run `MobileAccessSection.test.tsx` from the repo root on its own; it passes with `origin` shown.
  - `grep -rn "build:mobile\|mobileDir\|mobile-static\|TASKFLOW_MOBILE_DIR" --include=*.ts --include=*.tsx --include=*.json . | grep -v node_modules | grep -v docs/` prints nothing.
  - The negative `GET /mobile/` test from Step 1 stays. The pairing URL (`/mobile/pair#code=`, `mobile-auth.ts` ~line 213) is Section 2 Task 2's to replace; don't touch it here.
- [ ] **Step 5: Commit:** `chore: remove the mobile PWA and its serving and packaging`.

## Done when

- All six commits are in.
- `packages/mobile/` no longer exists. Section 3 recreates it as the Expo app.
- The handoff records the `mobile-core` export list and anything renamed.
