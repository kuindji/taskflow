# Section 4: Connection, pairing, saved machines

**Goal:** The owner pairs a machine once, by scanning, following the `taskflow://pair` link or typing the address and code. After that the app reconnects to the last machine whenever it opens.

- It survives app switches and network changes.
- It shows "Can't reach" or "removed this iPhone" instead of failing silently.
- It switches machines cleanly.
- It takes its colours from the connected machine's theme.

**Spec:** "Connection", "Backend changes → Protocol compatibility", "Look and layout → Type and colour" (machine theme).

## Files

- **Create in `packages/mobile/src/lib/`** (pure, `bun test`):
  - `machines.ts` and `machines.test.ts`: the saved-machine list
  - `connection-controller.ts` and `connection-controller.test.ts`
  - `app-state-wakeups.ts` and `app-state-wakeups.test.ts`: port of t3code `apps/mobile/src/connection/app-state-wakeups.ts`, MIT header
  - `theme-pick.ts` and `theme-pick.test.ts`
  - `lifecycle-tracker.ts` and `lifecycle-tracker.test.ts`
  - `archive-loader.ts` and `archive-loader.test.ts`
- **Create in `packages/mobile/src/native/`:**
  - `secure-store.ts`: `expo-secure-store` adapter, `keychainAccessible: WHEN_UNLOCKED_THIS_DEVICE_ONLY`
  - `preferences.ts`: AsyncStorage adapter for `lastUsedId`
  - `lifecycle.ts`: a `LifecycleSource` built on `AppState` and `expo-network`
  - `device-name.ts`: `expo-device` `deviceName`, falling back to `"iPhone"` or `"iPad"`
- **Create in `packages/mobile/src/connection/`:**
  - `ConnectionProvider.tsx`: owns the controller, wires the stores, provides `useConnection()`
  - `PairScreen.tsx`, `MachinesScreen.tsx`, `RevokedScreen.tsx`, `IncompatibleScreen.tsx`
  - `UnreachableNotice.tsx`
- **Modify:** `packages/mobile/src/App.tsx` (providers and deep links); `packages/mobile/package.json` (add `expo-device`).
- **Modify:** `packages/mobile-core/src/mobile-store.ts`: `loadArchivedTasks` resolves `true` on success and `false` when its request fails (it still records the error as today). Test it in `mobile-store.test.ts`.

## Interfaces

- **Consumes:**
  - `MobileClient`, `MobileTarget`, `LifecycleSource`, `parsePairingLink`, `normalizePairCode`, `exchangeMobilePairCode`, `checkMobileProtocol`, `useMobileStore`, `forgetExitedSdkSession`, `mobileBackendId`, `parseMachineAddress`, `HANDSHAKE_TIMEOUT_MS` (Section 1)
  - `createNativeWebSocket`, `ThemeProvider`, `buildMobileTheme(source: ThemeSource)` (Section 3)
  - the backend contract from Section 2
- **Produces:**

```ts
// lib/machines.ts
export interface SavedMachine { id: string; label: string; origin: string; token: string | null; pairedAt: string } // token null = revoked, kept so the owner sees which machine to pair again
export interface MachineList { machines: SavedMachine[]; lastUsedId: string | null }
// Stored in two places, as the spec says: `machines` in the Keychain (secure-store.ts, MACHINES_STORAGE_KEY),
// `lastUsedId` as a plain preference (preferences.ts, AsyncStorage, LAST_MACHINE_KEY = "taskflow.lastMachineId").
export function upsertMachine(list: MachineList, m: Omit<SavedMachine, "id"> & { id?: string }): MachineList; // same origin replaces token/label, keeps id
export function markRevoked(list: MachineList, id: string): MachineList;                // token -> null, entry and lastUsedId kept
export function removeMachine(list: MachineList, id: string): MachineList;            // clears lastUsedId if it was that one
export function renameMachine(list: MachineList, id: string, label: string): MachineList;
export const MACHINES_STORAGE_KEY = "taskflow.machines.v1";
// lib/app-state-wakeups.ts (t3code's shape: it keeps the time of the last real background, which "inactive" never touches)
export function wakeupOnActive(backgroundedAtMs: number | null, activeAtMs: number): "foreground-long" | "foreground-probe" | null; // null = never backgrounded (Control Center, alerts, app switcher)
export const LONG_BACKGROUND_AFTER_MS = 10_000;
// lib/theme-pick.ts
export function pickThemeRecord(themeId: string | undefined, records: readonly ThemeRecord[]): ThemeRecord; // falls back to DEFAULT_THEME_ID bundled theme
export function needsThemeRefetch(themeId: string | undefined, records: readonly ThemeRecord[]): boolean; // a selected id that is neither bundled nor in records (just imported on the desktop)
// lib/connection-controller.ts
export type ConnectionState =
    | { kind: "no-machines" }
    | { kind: "connecting"; machine: SavedMachine }
    | { kind: "connected"; machine: SavedMachine; client: MobileClient; updateSuggested: boolean }
    | { kind: "unreachable"; machine: SavedMachine; client: MobileClient }   // also when the very first connect hangs
    | { kind: "revoked"; machine: SavedMachine }
    | { kind: "incompatible"; machine: SavedMachine; verdict: "app-outdated" | "backend-outdated" };
export interface ConnectionController {
    getState(): ConnectionState; subscribe(listener: (s: ConnectionState) => void): () => void;
    init(): Promise<void>;                                     // load list, connect to lastUsedId
    pair(origin: string, code: string): Promise<{ ok: true } | { ok: false; message: string }>;
    // A second call with the same normalised origin and code while one is in flight returns the same promise
    // (the camera reports one QR many times, and the backend spends the code on the first exchange).
    switchTo(id: string): Promise<void>;
    remove(id: string): Promise<void>;                         // logout() first when it is the connected one
    retry(): void;
}
export interface ConnectionScope {
    machine: SavedMachine; client: MobileClient; isCurrent: () => boolean;
    backendId: string;      // mobileBackendId(`${machine.id}:${generation}`): A -> B -> A gets a fresh session-store key, so an old screen's cleanup can't touch the new runtime
    transport: SdkTransport; // the gated transport features use (see below); never the raw client
}
// Gated transport: wraps the client. After every (re)open the controller runs `handshake` again. Until it passes,
// `sendRequest` rejects with Error("not ready") and `onReconnect` handlers are not called; they're called once it passes.
// An incompatible verdict keeps the gate closed and moves to `incompatible`. useSdkSessionStore, the task launch flow
// and every screen get `scope.transport`, so a reconnect to an incompatible backend sends zero feature requests.
export function createConnectionController(deps: {
    load: () => Promise<MachineList>; save: (list: MachineList) => Promise<void>;
    createClient: (target: MobileTarget, onUnauthorized: () => void) => MobileClient;
    exchange: (origin: string, code: string) => Promise<PairExchangeResult>;
    attach: (scope: ConnectionScope) => () => void;            // runs BEFORE client.connect(): event + reconnect wiring; returns detach
    handshake: (scope: ConnectionScope) => Promise<SystemInfo>; // SYSTEM_INFO only; nothing else is sent before the protocol check
    loadData: (scope: ConnectionScope) => Promise<void>;        // stores + theme, after the check passes; again on every reconnect
    resetStores: () => void;                                     // machine stores, session-store backend, alerts, selection, open sheets/routes
    now: () => number; schedule: (run: () => void, delayMs: number) => () => void;
}): ConnectionController;
// Every connection gets a new generation. isCurrent() turns false the moment a switch, remove or revoke
// begins (before close()), so a continuation that resumes after any await checks it and drops its result.
// retry() keeps the generation (same client, same drafts). pair() takes an intent generation when it starts; a newer
// pair/switch/remove makes a late exchange result a no-op. Machine-list writes go through one serial queue, in call order.
export const UNREACHABLE_AFTER_MS = 8_000; // "reconnecting" this long becomes "unreachable"
```

`useConnection()` returns `{ state: ConnectionState; controller: ConnectionController; machines: SavedMachine[]; backendId: string | null; transport: SdkTransport | null; refreshArchived: () => void }`.

## Tasks

### Task 1: Saved machines and wakeup classification

- [ ] **Step 1: Write the tests.**
  - `machines.test.ts`:
    - Upserting the same origin twice keeps one entry, with the new token and the same id.
    - `removeMachine` of the last-used machine sets `lastUsedId` to `null`.
  - `markRevoked` sets the token to `null` and keeps the entry and `lastUsedId`. A later `upsertMachine` for the same origin restores a token on the same id.
    - `renameMachine` changes only the label.
  - `app-state-wakeups.test.ts`:
    - `wakeupOnActive(t, t + 12_000)` → `"foreground-long"`; `wakeupOnActive(t, t + 3_000)` → `"foreground-probe"`; `wakeupOnActive(null, t)` → `null` (Control Center).
  - `lifecycle-tracker.test.ts` for the pure state machine `lifecycle.ts` uses (`createLifecycleTracker(now)` with `onAppState(state)` returning the signal to emit):
    - `active → inactive → background → inactive → active` after 12 s → `"background"` then `"foreground-long"`; after 3 s → `"foreground-probe"`.
    - `active → inactive → active` → no signal.
- [ ] **Step 2:** Run them. Expected: FAIL.
- [ ] **Step 3: Implement** them, with `lib/lifecycle-tracker.ts` holding the tracker. `secure-store.ts` loads and saves the `machines` array as JSON under `MACHINES_STORAGE_KEY`; a parse failure returns an empty list and logs. `preferences.ts` keeps `lastUsedId` in AsyncStorage (`bunx expo install @react-native-async-storage/async-storage`). `lifecycle.ts` feeds `AppState` changes to the tracker, and maps `expo-network` `addNetworkStateListener` changes (type or `isInternetReachable` flips) to `"network-changed"`.
- [ ] **Step 4:** Run them. Expected: PASS.
- [ ] **Step 5: Commit:** `feat(mobile): saved machines and lifecycle signals`.

### Task 2: Connection controller

- [ ] **Step 1: Write `connection-controller.test.ts`,** with fake clients, a fake clock and an in-memory store.
  - `init()` with no machines → `no-machines`.
  - `init()` with `lastUsedId` → `connecting` → `connected` once the fake client reports connected, `handshake` resolves with `mobileProtocol` `{1,1}` and `loadData` resolves.
  - A `SYSTEM_INFO` with `{current: 2, minSupported: 2}` → `incompatible` / `app-outdated`, and the client is closed.
  - `{current: 2, minSupported: 1}` → `connected` with `updateSuggested: true`.
  - A client stuck in `reconnecting` **or in its first `connecting`** for `UNREACHABLE_AFTER_MS` → `unreachable`. Connecting again → `connected`.
  - **Order (M08):** `attach` runs before `client.connect()`. `handshake` resolves before `loadData` is called. With an incompatible `SYSTEM_INFO`, `loadData` is never called and no other request is sent. A client `onReconnect` calls `loadData` again.
  - `onUnauthorized` → `revoked` for that machine: `markRevoked` is saved and `resetStores()` runs.
  - `init()` with a revoked `lastUsedId` → `revoked`, with no client created. `switchTo` a revoked machine → `revoked`, no client.
  - **Generations (B02):**
    - `switchTo(b)` while `handshake` for a is still pending: a's handshake resolving later doesn't call `loadData` and doesn't change state.
    - `switchTo(b)` while a's `loadData` is pending: when it resolves, the state stays b's.
    - A → B → A quickly: only the last connection's `loadData` result is kept, and exactly one client is live.
    - Each scope's `backendId` includes the machine id and generation: A, then B, then A again gives three different ids.
    - `pair()` started for A, then `switchTo(b)` before the exchange resolves: the late exchange result changes neither the saved list nor the state.
    - Two `save` calls whose fake writes resolve in reverse order leave the second list stored.
  - **Try again keeps everything:** from `unreachable`, `retry()` doesn't call `resetStores`, `detach` or `createClient`; when the fake client reconnects, the gated `onReconnect` handlers run once, and the state returns to `connected` with the same `backendId`.
  - **Gated transport (M08):** after a reconnect whose `SYSTEM_INFO` is now incompatible, `scope.transport.sendRequest` rejects, `onReconnect` handlers registered on it are never called, and the state is `incompatible`. After a compatible reconnect, the handlers run once, after the handshake.
  - `init()` with a `lastUsedId` that names no saved machine → connects to the first saved machine, or `no-machines`.
  - Cold start on an incompatible A (its `SYSTEM_INFO` has no `mobileProtocol`) → `incompatible`; then `switchTo(b)` with a compatible B → `connected` to B.
  - `pair()`:
    - It normalises the code, saves the machine with the `label` from `SYSTEM_INFO.hostname` after the first connect, falling back to the MagicDNS first label, and connects.
    - Two calls with the same QR values while a deferred exchange is pending → one exchange request; both resolve `{ ok: true }`.
    - A 401 exchange gives `{ ok: false, message: "That code didn't work. Codes last 5 minutes and work once." }`.
    - A 429 gives `"Too many tries. Wait a minute and try again."`.
  - **Switching (Review Focus 3):**
    - `switchTo(b)` calls the old client's `close()` **before** `resetStores()`, and only then creates b's client.
    - An event the old fake client emits after `close()` doesn't reach the stores (the attached handler checks `isCurrent()`). Assert that the store's `applyEvent` spy isn't called.
  - `remove(id)` of the connected machine calls `logout()`, then `resetStores()`, then moves to the next machine or `no-machines`.
- [ ] **Step 2:** Run it. Expected: FAIL.
- [ ] **Step 3: Implement** `createConnectionController`. Keep exactly one live client. On switch, remove or revoke, in this order: bump the generation, detach, `close()`, `resetStores()`, then create the next client. `retry()` is different: it keeps the scope, client, stores and routes, calls the client's `retry()` (which replaces the socket within the same client, Section 1, so its reconnect path runs and the gated `onReconnect` resyncs mounted sessions), and restarts the unreachable timer.
- [ ] **Step 4:** Run it. Expected: PASS.
- [ ] **Step 5: Commit:** `feat(mobile): connection controller for one machine at a time`.

### Task 3: Provider, store wiring and machine theme

- [ ] **Step 1: Write `theme-pick.test.ts`.**
  - An id from `bundledThemes` returns that record.
  - An id present only in `records` (imported) returns it.
  - An unknown or absent id returns the `DEFAULT_THEME_ID` bundled record.
  - `needsThemeRefetch`: a bundled id → false; an id in `records` → false; an unknown id → true.
- [ ] **Step 2:** Run it. Expected: FAIL, then implement `pickThemeRecord`, then PASS.
- [ ] **Step 3: Implement `ConnectionProvider`.** Port the PWA's wiring order (`git show eac4827b:packages/mobile/src/App.tsx`, ~lines 66–105). It wires:
  - `createClient` → `new MobileClient({ target, createWebSocket: createNativeWebSocket, fetch: expoFetch, lifecycle, onUnauthorized })`, where `expoFetch` is `fetch` from `expo/fetch` (it honours `redirect: "manual"`); the exchange gets it too
  - `attach(scope)`, before dialing:
    - `client.subscribeEvents(e => { if (!scope.isCurrent()) return; store.applyEvent(e); forgetExitedSdkSession(e, scope.backendId); … })`, including the PWA's refresh when an unseen active parent task is restored
    - `SETTINGS_UPDATED` re-picks the theme. When `needsThemeRefetch` says the new id is missing (the owner just imported and selected it on the desktop), fetch `THEMES_LIST` again and apply the reply only if `isCurrent()` and the selected id hasn't changed since.
  - `handshake(scope)` → `SYSTEM_INFO`
  - `loadData(scope)` → `loadInitialData(scope.transport)`, then `THEMES_LIST` → `pickThemeRecord(settings.appearance.theme, themes)` → `buildMobileTheme(record.source)` → `ThemeProvider`. Each await is followed by an `isCurrent()` check. The store's own load generation (`mobile-store.ts` ~line 481) still guards its fetches.
  - `resetStores` → `useMobileStore.getState().reset()`, `useSdkSessionStore.getState().clearBackend(previous backendId)`, and a provider `resetKey` bump that remounts the navigator, so routes, sheets and selection start clean. Section 7 adds the alert detector's `dispose()` here.
  - `useSdkSessionStore` and every feature use `scope.transport` under `scope.backendId`, both exposed by `useConnection()`.
  - `refreshArchived()` (used by Section 5) goes through `lib/archive-loader.ts`: `createArchiveLoader(load: () => Promise<boolean>)` with `refresh()` and `reconnected(workspaceOpen: boolean)`. Archived data is refreshed every time a task workspace opens and on every gated `onReconnect` while one is open: the backend rewrites archived records without broadcasting them, so a once-only load goes stale. Concurrent calls share one in-flight load. Tests (`archive-loader.test.ts`): a `false` first load, then `reconnected(true)` → loads again; two `refresh()` calls while one is pending → one load; `reconnected(false)` → no load. This ports the PWA's reconnect case (`git show eac4827b:packages/mobile/src/screens/NewTaskWorktree.test.tsx`, ~line 524).
- [ ] **Step 4: Verify on a simulator** against the dev backend sandbox: pair with `scripts/dev-pair.ts`, switch the desktop theme, and the app's colours follow within a second.
- [ ] **Step 5: Commit:** `feat(mobile): connection provider, store wiring and machine theme`.

### Task 4: Pairing and machine screens

- [ ] **Step 1: Build the screens** to match the approved preview (`previews/claude`: "Pair a machine", "Machines", the revoked screen, the unreachable notice). Copy is from the preview:
  - **`PairScreen`:**
    - `CameraView` with `barcodeScannerSettings={{ barcodeTypes: ["qr"] }}` and `useCameraPermissions`.
    - "Type the code instead" switches to an Address field (keyboard `url`, no autocapitalise) and a Code field (`autoCapitalize="characters"`, shown as `XXXX-XXXX`), with font size ≥ 16.
    - A scanned value goes through `parsePairingLink(…, { allowLoopbackHttp: __DEV__ })`. Scanning pauses (`onBarcodeScanned` set to `undefined`) and the Pair button disables while a pairing is in flight. The Address field goes through `parseMachineAddress(…, { allowLoopbackHttp: __DEV__ })`; an invalid one shows "Use the machine's Tailscale name, like studio.tail1234.ts.net." Then `controller.pair`.
    - Camera denied shows "Camera access is off. Type the code instead." with the manual form.
  - **`MachinesScreen`:** the list (check mark on the connected one, "Last connected …"), tap to `switchTo`, swipe or Edit to Remove with a confirmation that names the machine, and "Pair a machine".
  - **`RevokedScreen`:** "<label> removed this iPhone" (or iPad), "Pair again", "Switch machine".
  - **`IncompatibleScreen`:**
    - `app-outdated`: "This app is older than <label> supports. Install the latest build from the Mac."
    - `backend-outdated`: "<label> needs a Taskflow update before this app can use it."
    - Both offer "Switch machine" (opens `MachinesScreen`), so a cold start on an incompatible machine doesn't strand the others.
  - **`UnreachableNotice`:** "Can't reach <label>. Check that Tailscale is connected on this iPhone and that <label> is awake.", with "Try again" → `controller.retry()`.
  - **Deep links:** `Linking.getInitialURL()` and `Linking.addEventListener("url")` route `taskflow://pair?...` to `PairScreen` with the values filled in. Exchange starts after one tap on "Pair <host>", never by itself: a link can come from anywhere.
- [ ] **Step 2: Verify on a simulator.** Use `agent-device` for taps, typing and the deep link. Check that:
  1. Pairing through the deep link works.
  2. Pairing by manual code typed as `ab12 cd34` works.
  3. Stopping the dev backend shows the unreachable notice after about 8 s, and restarting it reconnects with no tap.
  4. Revoking the device (`MOBILE_DEVICE_REVOKE` from a local-principal script, or Settings in a dev desktop) shows `RevokedScreen`.
  5. Pairing a second sandbox on another port, then switching between the two, shows each one's projects with nothing mixed in. Then Remove the second machine in Machines: the sandbox's device list (`MOBILE_DEVICES_LIST` from a local-principal script) no longer shows it.
  6. **Redirect:** a throwaway bun server on `127.0.0.1:18890` answers `POST /api/mobile/pair/exchange` with `307` to `127.0.0.1:18891`, whose server logs every request. Pairing through a dev link for `http://127.0.0.1:18890` fails with the code error, and `18891` logged nothing. Stop both servers.

  Save screenshots under `docs/superpowers/plans/2026-12-16-native-mobile-app/reviews/s4/`, then shut the simulator down.
- [ ] **Step 3: Commit:** `feat(mobile): pairing, machines, revoked and unreachable screens`.

## Done when

- The checks above pass on the simulator.
- The handoff records the sandbox ports used and any change to `UNREACHABLE_AFTER_MS`.
