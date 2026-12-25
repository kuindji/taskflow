# Section 3: iPhone and iPad

### Task 5: The native view

**Files:**
- Create: `packages/mobile/modules/taskflow-tile-background/expo-module.config.json`, `ios/TaskflowTileBackground.podspec`, `ios/TaskflowTileBackgroundModule.swift`, `ios/TaskflowTileBackgroundView.swift`; `packages/mobile/src/native/chat-background.tsx`

**Interfaces:**
- Produces: `ChatBackground(props: { canvasColor: string; tileColor: string; tileOpacity: number; style?: StyleProp<ViewStyle>; children: ReactNode }): ReactElement`

- [x] Port the iOS part of BearingKind's `packages/tile-background`. Module layout and podspec follow `taskflow-tab-bar`; the image comes from a resource bundle (`images/*.png`), not the app's asset catalog. Keep its own `CALayer` below React Native's background layers (`zPosition` -1025), and the flip for pattern images.
- [x] Two changes. Paint only the canvas colour when the opacity is 0. And keep only the last painted tile in the static cache. A tile at 3× takes about 5 MB, and trying themes would keep one for each.
- [x] `chat-background.tsx` uses `requireOptionalNativeModule("TaskflowTileBackground")`. Without the module it returns a plain `View` on `canvasColor` (Review Focus 5).

### Task 6: Behind the chat

**Files:** Modify `packages/mobile/src/lib/theme-build.ts` and its test, `packages/mobile/src/session/SessionScreen.tsx` and its test.

- [x] Failing tests. `buildMobileTheme(source).chatTileOpacity` equals `chatTileOpacity(theme.accent, theme.background)` for every bundled theme. In `SessionScreen.test.tsx`, with `../native/chat-background` mocked, a live chat and a transcript each render one `ChatBackground` with the theme's `background`, `accent` and `chatTileOpacity`; a terminal renders none.
- [x] `MobileTheme` gains `chatTileOpacity: number`. Its comment says every value is `#rrggbb`: correct that, and any test that loops over all values.
- [x] In `SessionConversation`, wrap `KeyboardAvoider` in `ChatBackground` with `styles.fill`, so the tile stays still when the keyboard opens.
- [x] Tests, typecheck, oxlint.
- [x] See it in an iPhone and an iPad simulator, one at a time, opened through `taskflow-cli sim open`: a chat, a transcript, a theme change with the chat open, the keyboard, rotation on the iPad, and an HTML page in the chat, whose frame is transparent here. Close them and remove the build output after.
- [x] Commit: `feat(mobile): the chat tile on iPhone and iPad (TSK-89)`. TestFlight is the owner's call.
