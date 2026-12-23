# Section 6: Push on the phone

### Task 6.1: The native side

**Files:**
- Modify: `packages/mobile/scripts/install-device.ts`, `packages/mobile/package.json`, `bun.lock`, `packages/mobile/app.config.ts`, `packages/mobile/src/generated/licenses.json` (through `scripts/gen-licenses.ts`)
- Create: `packages/mobile/src/native/push.ts`

**Interfaces — Produces:**

```ts
export type PushPermission = "granted" | "denied" | "undetermined";
export function pushPermission(): Promise<PushPermission>;
export function askPushPermission(): Promise<PushPermission>;     // alert and sound, no badge
export function readPushRegistration(): Promise<PushRegistration>; // throws when there is no token
export function onPushTokenChange(run: (token: string) => void): () => void;
export function onPushTap(run: (data: PushAlertData) => void): () => void; // also the tap that launched the app, once
export function setForegroundPushRule(show: (data: PushAlertData | null) => boolean): void;
export function clearPushes(sessionId: string): void;             // a viewed chat's delivered notification
export function parsePushData(notification: unknown): PushAlertData | null; // in src/lib/push-data.ts, pure
```

- Install with `bunx expo install expo-notifications expo-application` in `packages/mobile`. Plugin: `["expo-notifications", { enableBackgroundRemoteNotifications: false }]`.
- `environment` comes from `expo-application`'s push environment function (expected name `getIosPushNotificationServiceEnvironmentAsync`; confirm in the installed types), `null` meaning this device can't register (the simulator): `readPushRegistration` then throws. `bundleId` comes from `applicationId`. Do not derive either from `__DEV__`: a Release build installed from Xcode still uses the development service.
- A notification sent directly through APNs carries our object in the raw payload: `parsePushData` reads `request.trigger.payload.taskflow`, then `request.content.data.taskflow`. The docs don't say which. Confirm which one iOS fills in Task 7.2.

- [ ] Write the failing tests for `parsePushData`: both places; missing or wrong types → null; optional `sessionId`, `requestId` and `outcome`.
- [ ] Run. Expected: FAIL. Install, implement, run again. Expected: PASS.
- [ ] Build and start on the simulator (`bun run --cwd packages/mobile ios:sim`). Expected: the app starts. Shut the simulator down.
- [ ] Add a `--build-only` flag to `packages/mobile/scripts/install-device.ts`: it needs no UDID, skips the install and prints the app's path. Build with it and read the signed app: `codesign -d --entitlements - <app>` shows `aps-environment` for `com.bearingkind.taskflow.dev`. If signing fails because the app ID has no push capability, stop and tell the owner; it needs their Apple account. The production ID is checked in Task 7.3.
- [ ] Commit with `bun.lock`: `feat(mobile): add notifications support`.

### Task 6.2: Registration and the status line

**Files:**
- Create: `packages/mobile/src/lib/push-sync.ts`, `packages/mobile/src/lib/push-sync.test.ts`, `packages/mobile/src/push/PushProvider.tsx`
- Modify: `packages/mobile/src/App.tsx`, `packages/mobile/src/settings/SettingsScreen.tsx`

**Interfaces — Produces:**

```ts
export type PushStatus = "off" | "checking" | "ready" | "denied" | "no-key" | "old-machine" | "unavailable" | { error: string };
export interface PushSync {
    /** Connected, reconnected, settings, chats, permission or token changed. Runs again if called while running. */
    sync(): void;
    getStatus(): PushStatus;
    subscribe(listener: () => void): () => void;
    dispose(): void;
}
export function createPushSync(deps: { … native functions of 6.1, alertSettings, `anyChatOn()`, `send(payload)` for the current machine or null }): PushSync;
```

- Sends after every ready connection (`readyEpoch`), and when the switches, permission or token change. `registration` is null unless permission is granted.
- Asks for permission when "Show notifications" is switched on, or when a chat is `on` and permission is `undetermined`. Only while the app is active, and once per run.
- Nothing is sent before `alertSettings.isLoaded()`.
- The token from `onPushTokenChange` is kept and used; `readPushRegistration` runs only while there is no token yet: one read at a time, tried again at the next connection, return to the app or visit to Settings. Reading a token can call that listener itself, so reading on every change would loop.
- Each run holds the connection scope it began with and stops when `scope.isCurrent()` is false, also after waiting for iOS.
- Status line under the switches, hidden for `off`:
  - ready: `Notifications also arrive while the app is closed.`
  - no-key: `Only while the app is open. To get them when it's closed, add a push key on <machine>: Settings → Mobile Access.`
  - denied: `Notifications are turned off for Taskflow in iOS Settings.` with the button `Open iOS Settings`
  - old-machine: `Update Taskflow on <machine> to get notifications while the app is closed.`
  - unavailable: `This device can't receive notifications while the app is closed.`
  - error: `The last notification wasn't sent. <message>`
- Opening the Settings tab calls `sync()`, so a key just added on the Mac shows.

- [ ] Write the failing tests: first connect; reconnect; machine switch while a registration is running (its answer is dropped); quick switch flips end with the last state sent; permission denied → `registration: null`; no second prompt; a chat set On from the desktop prompts; `Message type "mobile:push-register" is not permitted for mobile` → `old-machine`; no token → `unavailable` and no crash, and the next connection tries again and registers; a token listener that fires during the read causes one registration, not a loop.
- [ ] Run. Expected: FAIL. Implement. Run again and type check. Expected: PASS.
- [ ] Commit: `feat(mobile): register for notifications`.

### Task 6.3: Taps, and the app being open

**Files:**
- Create: `packages/mobile/src/lib/push-open.ts`, `packages/mobile/src/lib/push-open.test.ts`
- Modify: `packages/mobile/src/alerts/AlertProvider.tsx` (share its `open` code), `packages/mobile/src/push/PushProvider.tsx`, `packages/mobile/src/lib/machines.ts`, `packages/mobile/src/session/use-session-visit.ts`, `packages/mobile/src/connection/app-connection.ts`, `packages/mobile-core/src/mobile-store.ts`

**Interfaces — Produces:**

```ts
export function machineOfPush(machines: readonly SavedMachine[], data: PushAlertData): SavedMachine | null; // token's part before "." === data.device
export function createPushOpen(deps: { … machines, connection state, `switchTo`, `openAlert`, `say(message)`, schedule }): { tapped(data: PushAlertData): void; dispose(): void };
```

- A tap waits until the machines are loaded and switches if the machine is another one. It then waits for two things, in either order: the connection state `connected` for that machine with the store's `initialLoaded` true (a failed first load leaves it false; `readyEpoch` comes too early), and `onReady` of the navigation container made for that connection (a switch remounts it). Then it opens the chat exactly as a banner tap does (`openAlert`, taken out of `AlertProvider`), with its request focused if it is still pending. If the chat isn't in the lists, it reloads and looks again: after a reconnect the lists can be old. Only a reload that succeeded may end in `Nothing to open`; after a failed one the tap waits for the next successful load or its timeout. For that, `loadInitialData` and `AppConnection.reloadData` return whether projects and tasks loaded.
- The tap is forgotten only once `openAlert` accepted it or it ended with a message. Data without `sessionId` (a test) only opens the app.
- It gives up after 30 s, or as soon as the owner switches machines. A newer tap replaces it.
- Messages: unknown or signed-out machine: `That machine is no longer paired with this device.` Not reached: nothing extra, the app already shows that the machine can't be reached. Chat gone: the banner's existing `Nothing to open`.
- A busy sheet keeps the screen, as for banner taps.
- While the app is active, a push is hidden only if the in-app banner already showed the same alert, and a banner is skipped if the push already showed (the detector can wait up to 10 s for a chat's workspace). `AlertProvider` keeps the keys of both for an hour, as long as a push can still arrive: `<pairing id>:<sessionId>:<requestId or outcome>`. `MobileAlert` gains `outcome`, taken from the SDK `SESSION_STATUS` event. Otherwise the push shows, so an alert missed during a reconnect, or while the app was coming to the front, isn't lost.
- Viewing a chat clears its delivered notification.

- [ ] Write the failing tests: closed app start; same machine; other machine; removed machine; machine that never connects; owner switches away meanwhile; second tap; data ready before navigation and after it; a failed first load that later succeeds; a chat found only after the reload; a reload that fails while the socket is down, then a reconnect that brings the chat; a test notification; the show-or-hide rule with a banner shown, a banner missed while reconnecting, a push shown before a late banner, a push retried 15 minutes after its banner, two turns finishing within a minute with the second one's event missed, the app opened between the event and the push, another machine, and unreadable data.
- [ ] Run. Expected: FAIL. Implement. Run all of `bun test packages/mobile/src/lib packages/mobile/src/alerts`. Expected: PASS.
- [ ] On the simulator, use `xcrun simctl push <udid> <bundle id> <file>` for: app closed, in the background, and open. For the open case, raise a real request on the sandboxed backend and push the same request id. Expected: each tap opens the chat; with the app open, one banner in total; a push for a request the app never saw still shows. Shut the simulator down.
- [ ] Commit: `feat(mobile): open the chat from a notification`.
