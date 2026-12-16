Release prebuilds can retain the development ATS exception, and a failed WebSocket handshake can leave the toolchain gate waiting indefinitely. The mobile typecheck and all 53 focused tests passed.

Full review comments:

- [P2] Reset the loopback ATS exception in release builds — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/app.config.ts:18-21
  After a development prebuild, building Release in the same checkout without `APP_VARIANT` retains `NSAllowsLocalNetworking: true`. Expo merges config into the existing `Info.plist`, so omitting the key does not clear it; `expo config --type introspect` confirmed the exception was still enabled with `APP_VARIANT` unset. Set it explicitly for both variants so Release honors the development-only exception in [the scaffold plan](docs/superpowers/plans/2026-12-16-native-mobile-app/03-expo-scaffold.md#L99).

- [P2] Bound the loopback gate’s WebSocket wait — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/dev/LoopbackPairCheck.tsx:14-26
  If the pairing exchange succeeds but the WebSocket never opens—for example, if the dev backend stops between the exchange and upgrade—`MobileClient` keeps retrying while this promise waits for only `connected` or `unauthorized`. The gate stays on “pairing…” and never reaches `client.close()`, so a retry from the UI can leave another client reconnecting in the background. Add a deadline that unsubscribes and lets the existing `finally` close the client, so the [native transport check](docs/superpowers/plans/2026-12-16-native-mobile-app/03-expo-scaffold.md#L137-L140) reports a failure instead of hanging.

- [P3] Parse percentage channels in CSS RGB overrides — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/shared/src/themes/color-utils.ts:67-68
  A theme override such as `--background: rgb(100% 0% 0%)` is valid CSS on desktop, but `parseCssColor` returns `null`, so `buildMobileTheme` silently uses the base background instead. Support percentage RGB channels by scaling them to 0–255 before clamping, and cover both comma and space syntax as specified by the [color helper contract](docs/superpowers/plans/2026-12-16-native-mobile-app/03-expo-scaffold.md#L43-L47).
