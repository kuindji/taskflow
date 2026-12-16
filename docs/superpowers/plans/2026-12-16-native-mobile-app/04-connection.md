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
- **Create in `packages/mobile/src/native/`:**
  - `secure-store.ts`: `expo-secure-store` adapter, `keychainAccessible: WHEN_UNLOCKED_THIS_DEVICE_ONLY`
  - `lifecycle.ts`: a `LifecycleSource` built on `AppState` and `expo-network`
  - `device-name.ts`: `expo-device` `deviceName`, falling back to `"iPhone"` or `"iPad"`
- **Create in `packages/mobile/src/connection/`:**
  - `ConnectionProvider.tsx`: owns the controller, wires the stores, provides `useConnection()`
  - `PairScreen.tsx`, `MachinesScreen.tsx`, `RevokedScreen.tsx`, `IncompatibleScreen.tsx`
  - `UnreachableNotice.tsx`
- **Modify:** `packages/mobile/src/App.tsx` (providers and deep links); `packages/mobile/package.json` (add `expo-device`).

## Interfaces

- **Consumes:**
  - `MobileClient`, `MobileTarget`, `LifecycleSource`, `parsePairingLink`, `normalizePairCode`, `exchangeMobilePairCode`, `checkMobileProtocol`, `useMobileStore`, `forgetExitedSdkSession`, `MOBILE_BACKEND_ID` (Section 1)
  - `createNativeWebSocket`, `ThemeProvider`, `buildMobileTheme` (Section 3)
  - the backend contract from Section 2
- **Produces:**

```ts
// lib/machines.ts
export interface SavedMachine { id: string; label: string; origin: string; token: string; pairedAt: string }
export interface MachineList { machines: SavedMachine[]; lastUsedId: string | null }
export function upsertMachine(list: MachineList, m: Omit<SavedMachine, "id"> & { id?: string }): MachineList; // same origin replaces token/label, keeps id
export function removeMachine(list: MachineList, id: string): MachineList;            // clears lastUsedId if it was that one
export function renameMachine(list: MachineList, id: string, label: string): MachineList;
export const MACHINES_STORAGE_KEY = "taskflow.machines.v1";
// lib/app-state-wakeups.ts
export function classifyWakeup(prev: "active" | "inactive" | "background", next: "active" | "inactive" | "background", awayMs: number): LifecycleSignal | null;
// lib/theme-pick.ts
export function pickThemeRecord(themeId: string | undefined, records: readonly ThemeRecord[]): ThemeRecord; // falls back to DEFAULT_THEME_ID bundled theme
// lib/connection-controller.ts
export type ConnectionState =
    | { kind: "no-machines" }
    | { kind: "connecting"; machine: SavedMachine }
    | { kind: "connected"; machine: SavedMachine; client: MobileClient; updateSuggested: boolean }
    | { kind: "unreachable"; machine: SavedMachine; client: MobileClient }
    | { kind: "revoked"; machine: SavedMachine }
    | { kind: "incompatible"; machine: SavedMachine; verdict: "app-outdated" | "backend-outdated" };
export interface ConnectionController {
    getState(): ConnectionState; subscribe(listener: (s: ConnectionState) => void): () => void;
    init(): Promise<void>;                                     // load list, connect to lastUsedId
    pair(origin: string, code: string): Promise<{ ok: true } | { ok: false; message: string }>;
    switchTo(id: string): Promise<void>;
    remove(id: string): Promise<void>;                         // logout() first when it is the connected one
    retry(): void;
}
export function createConnectionController(deps: {
    load: () => Promise<MachineList>; save: (list: MachineList) => Promise<void>;
    createClient: (target: MobileTarget, onUnauthorized: () => void) => MobileClient;
    exchange: (origin: string, code: string) => Promise<PairExchangeResult>;
    onConnected: (client: MobileClient) => Promise<SystemInfo>; // loads stores, returns SYSTEM_INFO
    resetStores: () => void;
    now: () => number;
}): ConnectionController;
export const UNREACHABLE_AFTER_MS = 8_000; // "reconnecting" this long becomes "unreachable"
```

`useConnection()` returns `{ state: ConnectionState; controller: ConnectionController; machines: SavedMachine[] }`.

## Tasks

### Task 1: Saved machines and wakeup classification

- [ ] **Step 1: Write the tests.**
  - `machines.test.ts`:
    - Upserting the same origin twice keeps one entry, with the new token and the same id.
    - `removeMachine` of the last-used machine sets `lastUsedId` to `null`.
    - `renameMachine` changes only the label.
  - `app-state-wakeups.test.ts`:
    - background → active with `awayMs` 12 000 gives `"foreground-long"`, and with 3 000 gives `"foreground-probe"`.
    - inactive → active after Control Center gives `null`.
    - active → background gives `"background"`.
- [ ] **Step 2:** Run them. Expected: FAIL.
- [ ] **Step 3: Implement** both. `secure-store.ts` loads and saves one JSON `MachineList` under `MACHINES_STORAGE_KEY`; a parse failure returns an empty list and logs. `lifecycle.ts` maps `AppState` changes through `classifyWakeup`, and `expo-network` `addNetworkStateListener` changes (type or `isInternetReachable` flips) to `"network-changed"`.
- [ ] **Step 4:** Run them. Expected: PASS.
- [ ] **Step 5: Commit:** `feat(mobile): saved machines and lifecycle signals`.

### Task 2: Connection controller

- [ ] **Step 1: Write `connection-controller.test.ts`,** with fake clients, a fake clock and an in-memory store.
  - `init()` with no machines → `no-machines`.
  - `init()` with `lastUsedId` → `connecting` → `connected` once the fake client reports connected and `onConnected` resolves with `mobileProtocol` `{1,1}`.
  - A `SYSTEM_INFO` with `{current: 2, minSupported: 2}` → `incompatible` / `app-outdated`, and the client is closed.
  - `{current: 2, minSupported: 1}` → `connected` with `updateSuggested: true`.
  - A client stuck in `reconnecting` for `UNREACHABLE_AFTER_MS` → `unreachable`. Connecting again → `connected`.
  - `onUnauthorized` → `revoked` for that machine. Its token is removed from the saved list but the entry stays, so the owner sees which machine to pair again.
  - `pair()`:
    - It normalises the code, saves the machine with the `label` from `SYSTEM_INFO.hostname` after the first connect, falling back to the MagicDNS first label, and connects.
    - A 401 exchange gives `{ ok: false, message: "That code didn't work. Codes last 5 minutes and work once." }`.
    - A 429 gives `"Too many tries. Wait a minute and try again."`.
  - **Switching (Review Focus 3):**
    - `switchTo(b)` calls the old client's `close()` **before** `resetStores()`, and only then creates b's client.
    - An event the old fake client emits after `close()` doesn't reach `onConnected` stores. Assert that the store's `applyEvent` spy isn't called.
  - `remove(id)` of the connected machine calls `logout()`, then `resetStores()`, then moves to the next machine or `no-machines`.
- [ ] **Step 2:** Run it. Expected: FAIL.
- [ ] **Step 3: Implement** `createConnectionController`. Keep exactly one live client. Every subscription the controller creates is torn down in `close` paths before `resetStores()`.
- [ ] **Step 4:** Run it. Expected: PASS.
- [ ] **Step 5: Commit:** `feat(mobile): connection controller for one machine at a time`.

### Task 3: Provider, store wiring and machine theme

- [ ] **Step 1: Write `theme-pick.test.ts`.**
  - An id from `bundledThemes` returns that record.
  - An id present only in `records` (imported) returns it.
  - An unknown or absent id returns the `DEFAULT_THEME_ID` bundled record.
- [ ] **Step 2:** Run it. Expected: FAIL, then implement `pickThemeRecord`, then PASS.
- [ ] **Step 3: Implement `ConnectionProvider`.** It wires:
  - `createClient` → `new MobileClient({ target, createWebSocket: createNativeWebSocket, fetch, lifecycle, onUnauthorized })`
  - `onConnected`:
    - `useMobileStore.getState().loadInitialData(client)`
    - `client.subscribeEvents(e => { useMobileStore.getState().applyEvent(e); forgetExitedSdkSession(e); })`
    - `THEMES_LIST` → `pickThemeRecord(settings.appearance.theme, themes)` → `ThemeProvider` (again on `SETTINGS_UPDATED`)
    - `SYSTEM_INFO`
  - `resetStores` → `useMobileStore.getState().reset()` plus `useSdkSessionStore.getState().clearBackend(MOBILE_BACKEND_ID)`
  - `useSdkSessionStore` uses the client as its transport under `MOBILE_BACKEND_ID`, as the PWA did.
- [ ] **Step 4: Verify on a simulator** against the dev backend sandbox: pair with `scripts/dev-pair.ts`, switch the desktop theme, and the app's colours follow within a second.
- [ ] **Step 5: Commit:** `feat(mobile): connection provider, store wiring and machine theme`.

### Task 4: Pairing and machine screens

- [ ] **Step 1: Build the screens** to match the approved preview (`previews/claude`: "Pair a machine", "Machines", the revoked screen, the unreachable notice). Copy is from the preview:
  - **`PairScreen`:**
    - `CameraView` with `barcodeScannerSettings={{ barcodeTypes: ["qr"] }}` and `useCameraPermissions`.
    - "Type the code instead" switches to an Address field (keyboard `url`, no autocapitalise) and a Code field (`autoCapitalize="characters"`, shown as `XXXX-XXXX`), with font size ≥ 16.
    - A scanned or typed value goes through `parsePairingLink(…, { allowLoopbackHttp: __DEV__ })` and then `controller.pair`.
    - Camera denied shows "Camera access is off. Type the code instead." with the manual form.
  - **`MachinesScreen`:** the list (check mark on the connected one, "Last connected …"), tap to `switchTo`, swipe or Edit to Remove with a confirmation that names the machine, and "Pair a machine".
  - **`RevokedScreen`:** "<label> removed this iPhone" (or iPad), "Pair again", "Switch machine".
  - **`IncompatibleScreen`:**
    - `app-outdated`: "This app is older than <label> supports. Install the latest build from the Mac."
    - `backend-outdated`: "<label> needs a Taskflow update before this app can use it."
  - **`UnreachableNotice`:** "Can't reach <label>. Check that Tailscale is connected on this iPhone and that <label> is awake.", with "Try again" → `controller.retry()`.
  - **Deep links:** `Linking.getInitialURL()` and `Linking.addEventListener("url")` route `taskflow://pair?...` to `PairScreen` with the values filled in. Exchange starts after one tap on "Pair <host>", never by itself: a link can come from anywhere.
- [ ] **Step 2: Verify on a simulator.** Use `agent-device` for taps, typing and the deep link. Check that:
  1. Pairing through the deep link works.
  2. Pairing by manual code typed as `ab12 cd34` works.
  3. Stopping the dev backend shows the unreachable notice after about 8 s, and restarting it reconnects with no tap.
  4. Revoking the device (`MOBILE_DEVICE_REVOKE` from a local-principal script, or Settings in a dev desktop) shows `RevokedScreen`.
  5. Pairing a second sandbox on another port, then switching between the two, shows each one's projects with nothing mixed in.

  Save screenshots under `docs/superpowers/plans/2026-12-16-native-mobile-app/reviews/s4/`, then shut the simulator down.
- [ ] **Step 3: Commit:** `feat(mobile): pairing, machines, revoked and unreachable screens`.

## Done when

- The checks above pass on the simulator.
- The handoff records the sandbox ports used and any change to `UNREACHABLE_AFTER_MS`.
