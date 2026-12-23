# Section 4: Desktop

### Task 4.1: Push key in Settings → Mobile Access

**Files:**
- Create: `packages/ui/src/components/settings/sections/PushKeyRow.tsx`, `packages/ui/src/components/settings/sections/PushKeyRow.test.tsx`
- Modify: `packages/ui/src/components/settings/sections/MobileAccessSection.tsx`

**Interfaces — Consumes:** 3.4. **Produces:** `PushKeyRow(props: { backendId: string; transport: MobileAccessTransport })`, shown under the paired devices while Mobile Access is enabled. It uses the section's existing `SettingRow`, `SettingInput` and `Button`.

Copy:
- Title `Push key`. Text: `Lets this Mac notify your phone while the app is closed. Create an APNs key for all topics at developer.apple.com → Certificates, Identifiers & Profiles → Keys. It needs a paid developer account and must belong to the team that signed the app.`
- Not set: `Choose .p8 file`, inputs `Key ID` and `Team ID`, `Save`. A name like `AuthKey_ABC123DEFG.p8` fills in the key ID.
- Set: `Key ABC123DEFG, team 9SX8S58CA8. Kept in this Mac's Keychain.`, buttons `Send test`, `Replace`, `Remove`.
- Unsupported: `Push keys are kept in the macOS Keychain, so this needs a Mac.`
- Test result per phone: `<device>: sent` or `<device>: <message>`.

- [ ] Write the failing tests: the four states; the file name fills the key ID; Save sends the file's text and clears it from the component afterwards, also after a failure; the backend's validation message shows; Replace can be cancelled; a machine switch during a request shows nothing from the old machine; test results; a file over 10 KB is refused with `That file isn't an Apple push key`.
- [ ] Run `bun test packages/ui/src/components/settings/sections/PushKeyRow.test.tsx`. Expected: FAIL. Implement. Run it and `MobileAccessSection.test.tsx`, one at a time. Expected: PASS.
- [ ] Commit: `feat(ui): push key in Mobile Access settings`.

### Task 4.2: Override in the session options

**Files:**
- Modify: `packages/session-ui/src/components/SdkComposer.tsx`, `packages/session-ui/src/components/SdkSessionView.tsx`, `packages/ui/src/components/workspace/SdkSessionPane.tsx`
- Test: `packages/session-ui/src/components/SdkComposer.test.tsx`, `packages/ui/src/components/workspace/SdkSessionPane.test.tsx`

**Interfaces — Produces:** an optional prop on `SdkSessionView` and `SdkComposer`:

```ts
/** Phone notifications for this chat; the option is hidden without it. */
notifications?: { value: ChatNotifications | null; onChange: (value: ChatNotifications | null) => void };
```

- A radio group `Notifications` with `Default`, `On`, `Off`, last in the popover, styled like the Effort choices. Hint: `For your phone. Chats started from this one get the same setting.`
- `hasConfigBar` is also true when only this option exists.
- The pane passes it only when the machine's `settings.mobileAccess.enabled` is true, reads the value from the chat's `SessionRef` in the store, and sends `SESSION_SET_NOTIFICATIONS`. A failure goes to the chat's existing action error.

- [ ] Write the failing tests: hidden without the prop; the three values; a change sends the right payload to the chat's own machine; hidden while Mobile Access is off; a value changed elsewhere shows up.
- [ ] Run. Expected: FAIL. Implement. Run each file alone. Expected: PASS.
- [ ] Look at both screens in headless Chrome against a sandboxed backend (see the handoff), light and dark.
- [ ] Commit: `feat(ui): notification setting in session options`.
