# Section 4: Mobile limits and notifications

## Task 4.1: Loading

**Files:**
- Create: `packages/mobile/src/lib/usage-limits-load.ts` + `.test.ts`, `packages/mobile/src/limits/useUsageLimits.ts`

**Consumes:** `MSG.USAGE_LIMITS_GET`, `UsageLimitsResponse` (1.1); `useConnection().transport` and `backendId`.

**Produces:**

```ts
interface UsageLimitsLoad {
    accounts: UsageLimitAccount[] | null;
    status: "idle" | "loading" | "failed" | "unsupported";
}
interface UsageLimitsLoader {
    getSnapshot(): UsageLimitsLoad;
    subscribe(listener: () => void): () => void;
    /** Loads, or joins the load in flight. */
    load(): Promise<void>;
    /** Drops rows and any answer still on its way. */
    dispose(): void;
}
function createUsageLimitsLoader(request: () => Promise<UsageLimitsResponse>): UsageLimitsLoader;
/** Whether a load is due; pure, so the hook has no rules of its own. */
function shouldLoad(prev: LoadGate | null, next: LoadGate): boolean;
interface LoadGate { active: boolean; readyEpoch: number; socketUp: boolean; foreground: boolean }
function useUsageLimits(active: boolean): UsageLimitsLoad & { reload: () => Promise<void> };
```

An error matching `/not permitted for mobile|No handler for message type/` is `unsupported`: that is what a backend without this request answers. The hook makes one loader per `backendId` and disposes it when the machine changes. `active` means the Limits tab is selected and the Home route is focused. After a drop, `readyEpoch` stays positive and the state stays `connected` for up to 8 s, while requests are already rejected. On a first connection it is the other way round: requests work once `readyEpoch` is positive, but the state stays `connecting`, and `useSocketStatus()` null, until the projects have loaded. So `socketUp` is a pure function in the same file:

```ts
/** connecting → true; connected → status is null or "connected"; every other kind → false. */
function isSocketUp(kind: ConnectionState["kind"], status: MobileConnectionStatus | null): boolean;
```

Accepted: a drop between the first handshake and the end of the project load isn't visible here, so one request may be rejected. The screen shows "Connecting…" for it, and the reopened socket's handshake brings a new `readyEpoch`, which loads again.

The connection is ready when `readyEpoch > 0` and `socketUp`. A load is due when `active`, ready and `foreground` first hold together, whenever any of them comes back, and for each new `readyEpoch` while they hold. The backend's 2-minute throttle makes the extra requests cheap. `reload()` sends nothing while not ready; the next ready moment loads by itself.

- [ ] **Step 1: Failing tests:** `isSocketUp` for each case above; first connection with the handshake done and projects still loading → loads; two `load()` calls send one request; a failure keeps the rows; both old-backend messages give `unsupported`; an answer after `dispose()` changes nothing. `shouldLoad`: tab selected before the handshake → loads once when ready; the same backend reconnecting while active → loads again; a drop before the unreachable timer (same `readyEpoch`, `socketUp` false) → no load on selecting the tab or coming to the foreground, then one when the socket returns, with or without a new epoch; a failed load while `connecting`, then a new epoch → loads again; coming to the foreground while ready → loads; another tab selected or another route on top → never.
- [ ] **Step 2:** Implement; pass; commit `feat(mobile): load usage limits`.

## Task 4.2: Limits tab

**Files:**
- Create: `packages/mobile/src/limits/{LimitsScreen,WeeklyLimitsCard}.tsx`
- Modify: `RootNavigator.tsx` (add the tab between the other two; its icon already ships with the native bar)

The card follows Task 2.2's description, using `ListSection`, `AppText`, `agentPenIconName` and `theme.accent / warning / destructive` for the bar. The track is `theme.muted`; quiet text and "—" are `theme.cardMutedForeground`. Text in band colours uses the existing contrast-checked `theme.chatAccent`, `ansiYellow` and `ansiRed`; error lines are `theme.ansiRed`, not `destructive`. Bar height 5 pt.

The screen has a `GradientEdgeHeader` titled "Limits" with the machine name under it, pull to refresh, and content at most 600 pt wide. The measured header height is the content's top padding, the scroll-indicator inset and the refresh control's `progressViewOffset`, as in `SidebarScreen`; the bottom ends at `useTabBarClearance()`. It has no separate refresh button: pulling is the refresh.

States. The body follows the load first: a running first load says "Reading limits…" even while the state is still `connecting`. A failed load during `connecting` shows "Connecting…", since the next handshake loads again.

- Connecting, handshake not done, no rows yet: "Connecting…"
- Socket dropped but not yet unreachable: "Reconnecting…" under the title, where the machine name is, by the same rule as `SidebarScreen`'s `isReconnecting` (move that rule into a shared hook; here only its `connected` half counts); rows stay, and with no rows the body also says "Reconnecting…"
- Ready, first load: "Reading limits…"
- `unsupported`: "Update Taskflow on this machine to see limits."
- Connection `unreachable`, no rows: "Can't reach this machine." with "Try again", which calls `controller.retry()`
- Connected but `failed`, no rows: "Couldn't load limits." with "Try again", which reloads
- Revoked or incompatible: "Can't reach this machine.", no button; Projects explains why
- Rows showing while unreachable or after a failed load: the same line above them; the rows keep their own times
- No accounts: "Install and sign in to Claude, Codex or Antigravity to see limits."

VoiceOver reads each row as one element, for example "Codex Pro, 61 percent used, resets Sat 21:11".

- [ ] **Step 1:** Implement. **Step 2:** typecheck, lint and `bun test packages/mobile/src/lib` pass.
- [ ] **Step 3:** Check in the iPhone simulator against a sandbox backend: rows, pull to refresh, dark and light theme.
- [ ] **Step 4:** Commit `feat(mobile): limits tab`.

## Task 4.3: "Show notifications"

**Files:**
- Create: `packages/mobile/src/alerts/alert-preference.ts` + `.test.ts`
- Modify: `packages/mobile/src/native/preferences.ts` (`loadAlertsEnabled`, `saveAlertsEnabled`, key `taskflow.alertsEnabled`), `packages/mobile/src/alerts/AlertProvider.tsx`, `packages/mobile/src/settings/SettingsScreen.tsx`, `packages/mobile/src/App.tsx` (load at start)

**Produces:**

```ts
function createAlertPreference(storage: {
    load(): Promise<boolean | null>;
    save(enabled: boolean): Promise<void>;
}): {
    isEnabled(): boolean; // false until loaded
    subscribe(listener: () => void): () => void;
    load(): Promise<void>;
    set(enabled: boolean): void;
};
```

Nothing stored, or a failed read, means on. Until the value has loaded no alert shows, so a phone with alerts off never flashes one at launch. A `set` made before the load finishes wins.

`AlertProvider`: the detector's `isForeground` becomes "app active and alerts enabled", read at call time, so nothing is scheduled while alerts are off or still loading. Turning alerts off also calls `detector.backgrounded()`, which cancels waiting alerts (they can wait 750 ms, or 10 s for an unknown session), and clears a visible banner. The detector keeps tracking statuses, so turning alerts on replays nothing.

Settings gets a "Notifications" section between Machines and About: a native `Switch` labelled "Show notifications", footer "Shows a banner in the app when a session needs you. Saved on this device."

- [ ] **Step 1: Failing tests:** off until loaded; null → on; rejected load → on; stored false → off; `set(false)` before the load ends stays off; `set` saves and notifies.
  In `alert-detector.test.ts`: an attention event, then off, then on within 750 ms emits nothing; the same for a request waiting for its workspace.
- [ ] **Step 2:** Implement; pass.
- [ ] **Step 3:** In the simulator, make a session ask for approval with the switch on (banner), then off (no banner, the sidebar still shows the request); relaunch and confirm it stayed off.
- [ ] **Step 4:** Commit `feat(mobile): show notifications setting`, update the handoff.
