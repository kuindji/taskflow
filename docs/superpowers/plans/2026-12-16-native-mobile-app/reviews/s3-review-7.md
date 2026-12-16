The production transform still loads the dev-only gate, and the theme parser discards a valid form of RGB override. Typechecking and 130 scoped tests passed; native builds and on-device behavior were not verified.

Full review comments:

- [P3] Keep the toolchain gate out of release bundles — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/App.tsx:5-5
  The `__DEV__` check removes the rendered screen, but the static import still loads it. I verified that Metro’s production iOS transform retains an unconditional `require` for `GateScreen`, which initializes the session store and registers native WebSocket listeners even when the gate is never shown. Move the import behind `__DEV__` so Metro can drop it, as required by the [scaffold plan](docs/superpowers/plans/2026-12-16-native-mobile-app/03-expo-scaffold.md#L106).

- [P3] Accept exponent notation in CSS RGB values — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/shared/src/themes/color-utils.ts:50-51
  An imported theme override using valid CSS such as `rgba(255 255 255 / 8e-2)` works on desktop but is silently discarded on mobile. I reproduced `buildMobileTheme` falling back to `#313244`, while the equivalent `.08` override produces `#30303f`. Accept exponent notation for channels and alpha and add an equivalence test for the documented [`rgb()`/`rgba()` support](docs/superpowers/plans/2026-12-16-native-mobile-app/03-expo-scaffold.md#L45).
