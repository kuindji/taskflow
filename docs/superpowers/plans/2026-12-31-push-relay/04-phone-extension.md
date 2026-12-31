# Section 4: the extension that decrypts

Read the spec's "Encryption" and "The iPhone build" part of the TSK-60 spec. Load the project memory on simulator builds before building; run one native build at a time.

## Files

- `packages/mobile/targets/notification-service/`: `NotificationService.swift`, `PushEnvelope.swift`, `Info.plist`
- `packages/mobile/plugins/notification-service.ts` (new), `packages/mobile/app.config.ts`, `packages/mobile/tsconfig.json` (include `plugins`)
- `packages/mobile/scripts/check-push-envelope.ts` (new), `check-push-envelope.swift` (new), `testflight.ts`, `install-device.ts`

### Task 4.1: Decrypting in Swift

`PushEnvelope.swift` imports only Foundation, CryptoKit and Security, so it also compiles on the Mac.

**Produces:**

```swift
struct PushContents: Decodable { let text: String; let answerable: Bool; let thread: String; let data: [String: String] }
enum PushOpening { case opened(PushContents), unknownKey, unreadable }
struct PushKeyring {
  /// Entries of the Keychain item `taskflow.push-keys.v1`: `[{ "keyId", "secret", "expiresAt"? }]`; other fields are ignored.
  init?(json: Data)
  /// Nil when the item can't be read, such as before the first unlock.
  static func load() -> PushKeyring?
  func open(_ sealed: [AnyHashable: Any], now: Date) -> PushOpening
}
```

- The item has expo-secure-store's shape, as in `PushAnswerSender.swift`: service `app:no-auth`, the key as `kSecAttrGeneric` and `kSecAttrAccount`. `expiresAt` is in milliseconds; an expired entry counts as unknown.
- A missing item is an empty keyring (`unknownKey`). A Keychain that refuses is `nil`, treated as `unreadable`.

- [ ] Write the check first: `bun scripts/check-push-envelope.ts` compiles `PushEnvelope.swift` and `check-push-envelope.swift` with `xcrun swiftc` into a temporary folder, runs it on `packages/shared/src/push-relay/fixtures/envelope.json`, and deletes the folder. It asserts: the fixture's exact contents; `unknownKey` for another ID and for an expired entry; `unreadable` for a changed byte in `c`, a wrong secret, `v: 2` and missing fields.
- [ ] Implement, run: prints `ok`. Commit `feat(mobile): open encrypted notifications in Swift`.

### Task 4.2: The target

`NotificationService` handles the notification:

| Opening | Result |
|---|---|
| `opened` | body = text, `threadIdentifier` = thread, `userInfo["taskflow"]` = data, `userInfo["sealed"]` removed, category `taskflow.request` if answerable |
| `unreadable` | left as it came: general text, with sound |
| `unknownKey` | general text, no sound, `interruptionLevel = .passive` |

It calls its content handler exactly once. `serviceExtensionTimeWillExpire` delivers what came.

`app.config.ts`:

- Add our own config plugin, built on `expo/config-plugins` (`withXcodeProject`, `withEntitlementsPlist`, `withDangerousMod` for the files). Not `@bacons/apple-targets`: version 5 crashes when `expo prebuild` runs on an existing `ios/` (its issue 201), and both our build scripts do that. The plugin creates the target once, embeds it in the app, makes the app depend on it, and on later runs only updates its settings. Bundle ID: the app's plus `.notifications`; deployment target 18.0; the app's team; Swift 6 only if the sources compile with it.
  - `xcode`'s `addTarget` silently leaves out the app's dependency on the target when the project has no `PBXTargetDependency` and `PBXContainerItemProxy` sections, and Expo's has none. Create both first.
  - Take the version from `config.version` and `config.ios.buildNumber` (or 1), not from the app target's build settings, which say something else than its Info.plist.
  - Set `TARGETED_DEVICE_FAMILY` to `1,2`, automatic signing and `APPLICATION_EXTENSION_API_ONLY`. Replace the `keychain-access-groups` array instead of adding to it, or a switch of variant keeps the other one's groups.
- App entitlement `keychain-access-groups`, **in this order**: `$(AppIdentifierPrefix)<bundle ID>`, then `$(AppIdentifierPrefix)<bundle ID>.push`. The first is where items without a group are saved. With the shared group first, the saved machines and their tokens would become readable to the extension.
- Extension entitlement: only the `.push` group.
- `extra.pushKeyGroup` = `<appleTeamId>.<bundle ID>.push`.

- [ ] Generate the project once with `APP_VARIANT=development bunx expo prebuild --platform ios --clean --no-install`, then twice more without `--clean`, the last time with `APP_VARIANT=production`: no crash, the target is there once with its Swift files, and its bundle ID and entitlements follow the variant.
- [ ] Build for the simulator. Seed the Keychain item through the running app (Section 5 isn't there yet: a temporary call, not committed) and use `xcrun simctl push` with the fixture's envelope. See the decrypted text, Approve and Deny, and that a tap opens the chat. Then an unknown key ID: general text.
- [ ] If the simulator doesn't run the extension for `simctl push`, record that and leave the check to Section 6. Don't claim it.
- [ ] Commit `feat(mobile): add the notification extension`.

### Task 4.3: Builds can't ship without it

- [ ] `testflight.ts`: after archiving, also require `PlugIns/*.appex`, and read the signed entitlements of both. Exact matches, not endings: the app's first Keychain group equals its own `application-identifier`; its second, the extension's only group and `extra.pushKeyGroup` in the built app's config are the same string. Fail before uploading, as `requirePushEntitlement` does. Put the check where `install-device.ts` can call it too.
- [ ] Test the entitlement check on plist texts: good, extension missing, wrong order, extension with the app's group, two different `.push` groups, a prefix that isn't the team ID.
- [ ] Section checks: mobile typecheck, lint, touched tests. Delete build output. Commit `build(mobile): check the notification extension before an upload`.
