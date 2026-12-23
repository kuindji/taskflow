# Section 5: Phone settings and banner

### Task 5.1: The switches

**Files:**
- Rename: `packages/mobile/src/alerts/alert-preference.ts` → `alert-settings.ts`, `alert-preference-store.ts` → `alert-settings-store.ts`, and the test
- Modify: `packages/mobile/src/native/preferences.ts`, `packages/mobile/src/settings/SettingsScreen.tsx`, `packages/mobile/src/App.tsx`, `packages/mobile/src/alerts/AlertProvider.tsx`

**Interfaces — Produces:**

```ts
export interface AlertSettingsStore {
    get(): PhoneAlertSettings;          // everything off until loaded
    isLoaded(): boolean;
    subscribe(listener: () => void): () => void;
    load(): Promise<void>;
    set(patch: Partial<PhoneAlertSettings>): void;
}
export const alertSettings: AlertSettingsStore;
```

- Storage: `taskflow.alertsEnabled` stays the key for "Show notifications", so a stored choice is kept; new keys `taskflow.alertRequests` and `taskflow.alertFinished`. Nothing stored gives `DEFAULT_PHONE_ALERT_SETTINGS`.
- Settings rows: `Show notifications`; then `Permissions and questions` and `Finished or waiting for you`, shown when the first is on or a chat in the loaded projects and tasks is set to `on`. Footer: `Tells you when a chat needs you. You can set one chat differently in its session options. Saved on this device.`

- [ ] Write the failing tests: nothing stored → off, on, off; stored `true` and stored `false` kept; a `set` during the load isn't undone; one switch doesn't change another; a failed save keeps the value for this run.
- [ ] Run `bun test packages/mobile/src/alerts`. Expected: FAIL. Implement. Run again, and `bun run --cwd packages/mobile typecheck`. Expected: PASS.
- [ ] Commit: `feat(mobile): choose which notifications to get`.

### Task 5.2: The banner follows them

**Files:**
- Modify: `packages/mobile/src/lib/alert-detector.ts`, `packages/mobile/src/alerts/AlertProvider.tsx`
- Test: `packages/mobile/src/lib/alert-detector.test.ts`

**Interfaces — Produces:** `createAlertDetector` gets `settings: () => PhoneAlertSettings`; `isForeground` means only that. `Owner` gains `notifications?: ChatNotifications`.

- `wantsSessionAlert` is asked once, in `emit`, with the chat's value at that moment. Everything before it keeps following events as today.
- Turning a switch off removes the banner showing if its chat no longer wants it.

- [ ] Write the failing tests: defaults → no banner; everything off and one chat `on` → a banner for its request, none when its turn ends; `off` with everything on; "Finished" on → the `waiting` banner for SDK and CLI; the value changing between the event and the settle; a chat that turns up through `ownersChanged` uses its value.
- [ ] Run. Expected: FAIL. Implement. Run the whole file. Expected: PASS.
- [ ] Commit: `feat(mobile): the banner follows the notification settings`.

### Task 5.3: Override in the session options sheet

**Files:**
- Modify: `packages/mobile/src/session/SessionOptionsSheet.tsx`, `packages/mobile/src/session/SessionMenuButton.tsx`
- Test: `packages/mobile/src/session/SessionMenuButton.test.tsx`

**Interfaces — Produces:** sheet props `notifications: ChatNotifications | null` and `onSetNotifications(value: ChatNotifications | null): void`. A section `Notifications` with chips `Default`, `On`, `Off`, last in the sheet, and the hint `Chats started from this one get the same setting.` It sends `SESSION_SET_NOTIFICATIONS`; the shown value comes from the `SessionRef`, and a failure shows in the sheet's error.

- [ ] Write the failing tests: the value shown for absent, on and off; each chip's payload; the error of an older Mac (`Message type "session:set-notifications" is not permitted for mobile`) shows as `Update Taskflow on this machine to use this.`
- [ ] Run. Expected: FAIL. Implement. Run again. Expected: PASS.
- [ ] Commit: `feat(mobile): notification setting in session options`.
