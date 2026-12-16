# Section 3: Expo app scaffold and toolchain gate

**Goal:** Prove the native toolchain end to end before any UI work, then lay the foundations every later section uses. The proof:

- an Expo dev client builds in this bun monorepo, installs on a simulator and on the owner's iPhone, and imports the workspace packages with a single React copy
- the ported native modules load
- the app themes itself from a Taskflow theme

The section also settles the markdown renderer.

**Gate:** Stop and report to the owner if Task 1 or Task 2 can't be made to work. Fallbacks that change the spec (moving the app out of the workspace, or a hoisted linker for the whole repo) are the owner's call.

**Spec:** "Build and install", "Connection → Transport and Lifecycle", "Look and layout → Type and colour", "Sessions → Markdown renderer".

## Files

- **Create `packages/mobile/`:**
  - `package.json` (`@taskflow/mobile`, private)
  - `app.config.ts`, `metro.config.js`, `babel.config.js`, `tsconfig.json`
  - `index.ts`, `.gitignore` (`/ios/`, `/android/`, `/.expo/`, anchored: an unanchored `ios/` would also ignore `modules/*/ios/`, the hand-written Swift sources)
  - `assets/fonts/JetBrainsMono-Regular.ttf` and `JetBrainsMono-Bold.ttf` (OFL; add `assets/fonts/OFL.txt`)
  - `assets/icon.png` (from `electron/build/icon.png`, 1024 px)
  - `src/App.tsx`, `src/dev/GateScreen.tsx`
  - `src/theme/theme.ts`, `src/theme/ThemeProvider.tsx`
  - `src/lib/theme-build.ts` and `src/lib/theme-build.test.ts`
  - `src/lib/websocket-events.ts` and `src/lib/websocket-events.test.ts`
  - `src/native/websocket.ts`
  - `modules/taskflow-websocket/` (`expo-module.config.json`, `ios/TaskflowWebSocketModule.swift`, `ios/TaskflowWebSocket.podspec`)
  - `modules/taskflow-background-grace/` (`expo-module.config.json`, `ios/TaskflowBackgroundGrace*.swift`, podspec)
  - `scripts/install-device.ts`
  - `scripts/dev-pair.ts`
- **Modify:**
  - `packages/shared/src/themes/color-utils.ts`: add `mixColors` and `contrastRatio`. Test: `color-utils.test.ts`.
  - `.oxlintrc.json`: add `packages/mobile/src/**/*.{ts,tsx}` to the React rule globs, not the browser env.
  - root `package.json`: `"dev:mobile": "cd packages/mobile && bun run dev"`.
  - `THIRD_PARTY_LICENSES.md`: the t3code files and modules ported here, JetBrains Mono (OFL).

## Interfaces

- **Consumes:** `@taskflow/shared` themes (`bundledThemes`, `deriveTheme`, `ResolvedTheme`), `@taskflow/mobile-core`, and `@taskflow/session-ui/core` (Section 1).
- **Produces:**

```ts
// packages/shared/src/themes/color-utils.ts
export function parseCssColor(value: string): { r: number; g: number; b: number; a: number } | null; // #rgb, #rrggbb, #rrggbbaa, rgb()/rgba() (comma or space syntax); anything else -> null
export function mixColors(a: string, b: string, amount: number): string; // amount of a, 0..1; inputs via parseCssColor; "#rrggbb" out
export function contrastRatio(a: string, b: string): number;             // WCAG relative luminance ratio
// packages/mobile/src/lib/theme-build.ts (no react-native import)
export interface MobileTheme {
    background: string; foreground: string; card: string; cardForeground: string;
    secondary: string; secondaryForeground: string; muted: string; mutedForeground: string;
    accent: string; accentForeground: string; primary: string; primaryForeground: string;
    success: string; warning: string; info: string; destructive: string; destructiveForeground: string;
    border: string; hairline: string;            // border at 80% over background
    selected: string;                            // accent 15% over background (active task / workspace)
    warningTint: string; destructiveTint: string; infoTint: string;
    ansi: AnsiColors;                            // for code tokens and command output
}
export function buildMobileTheme(source: ThemeSource): MobileTheme;
// Derives with overrides, then for any token parseCssColor can't read, falls back to the same token derived without overrides.
// packages/mobile/src/theme/ThemeProvider.tsx
export function ThemeProvider(props: { theme: MobileTheme; children: ReactNode }): ReactElement;
export function useTheme(): MobileTheme;
export const FONT_CODE = "JetBrainsMono-Regular";
// packages/mobile/src/native/websocket.ts
export function createNativeWebSocket(url: string, protocols: string[]): MobileWebSocketLike; // native module; falls back to RN WebSocket
export function isNativeWebSocketAvailable(): boolean;
```

`scripts/dev-pair.ts`:

- Usage: `bun packages/mobile/scripts/dev-pair.ts --port-file <file>`.
- Start every sandbox with `TASKFLOW_PORT_FILE=<scratch>/port.json`: without it the backend writes its port and API token to a PID-scoped file in the system temp dir (`config.portFile`, `backend/src/config.ts` ~line 213).
- It reads the port and local API token from that file, sends `MOBILE_PAIR_CREATE` as the local principal, and prints the `taskflow://pair` link and the code. With `--info` it also prints `SYSTEM_INFO`.
- It works with the dev backend sandbox (`TASKFLOW_DEV=1`, fake `HOME`, `TASKFLOW_DEV_PORT`) that later sections use for simulator checks over loopback.

## Tasks

### Task 1: Expo app that builds in the monorepo (gate)

- [ ] **Step 1: Create the app with Expo SDK 58.**
  - In `packages/mobile`, create `package.json` with `expo@~58.0.26` and `expo-dev-client`.
  - Add packages with `bunx expo install`: `react-native`, `react`, `react-native-safe-area-context`, `react-native-screens`, `@react-navigation/native`, `@react-navigation/native-stack`, `expo-secure-store`, `expo-camera`, `expo-network`, `expo-haptics`, `expo-font`, `expo-build-properties`, `@legendapp/list`. `bunx expo install` picks the SDK-matched versions. Add `zustand` with `bun add`, at the version `@taskflow/session-ui` uses: the Metro resolver below pins it to this package.
  - Workspace deps: `@taskflow/shared`, `@taskflow/mobile-core`, `@taskflow/session-ui` (all `workspace:*`).
  - Dev deps: `typescript` and the SDK-matched `@types/react` (`bunx expo install -- --dev @types/react`); the PWA's manifest that had them is gone.
  - `"main": "./index.ts"`; `index.ts` imports the polyfills (Section 5 adds them) and calls `registerRootComponent(App)` from `expo` with `src/App`.
  - Scripts:
    - `"dev": "bunx expo start --dev-client"`
    - `"ios:sim": "bunx expo run:ios"`
    - `"ios:device": "bun scripts/install-device.ts"`
    - `"typecheck": "tsc --noEmit"`
- [ ] **Step 2: Write `app.config.ts`.**
  - name "Taskflow", slug `taskflow-mobile`, scheme `taskflow`, `icon: "./assets/icon.png"`
  - `ios.bundleIdentifier: "com.kuindji.taskflow.mobile"`, `ios.appleTeamId: "9SX8S58CA8"`, `ios.supportsTablet: true`
  - `expo-build-properties` with `ios.deploymentTarget: "18.0"`
  - `expo-camera` with `cameraPermission: "Scan the pairing code shown in Taskflow on your computer."` and `barcodeScannerEnabled: true`
  - `expo-secure-store`
  - `expo-font` with the two JetBrains Mono files
  - `ios.infoPlist.NSAppTransportSecurity.NSAllowsLocalNetworking: true` only when `APP_VARIANT === "development"` (simulator over loopback). Release builds rely on Tailscale's valid certificates.
  - `experiments.reactCompiler: false`
- [ ] **Step 3: Write `metro.config.js`.**
  - Start from `getDefaultConfig(__dirname)`.
  - `watchFolders`: the repo root.
  - `resolver.unstable_enablePackageExports = true`, so `@taskflow/session-ui/core` resolves through `exports`.
  - A `resolver.resolveRequest` that resolves `react`, `react/jsx-runtime`, `react-native` and `zustand` from `packages/mobile`'s own `node_modules` whatever the importer. One React copy is required: `useSdkSessionStore` is created inside `@taskflow/session-ui`.
- [ ] **Step 4: Write `src/dev/GateScreen.tsx`** (dev-only, behind `__DEV__`). It shows a green or red line for each check:
  - `MOBILE_PROTOCOL_VERSION` is imported from `@taskflow/shared`
  - `checkMobileProtocol(...)` from mobile-core returns `"ok"` on a stub
  - a component calls `useSdkSessionStore((s) => s.sessions)` and renders without "Invalid hook call"
  - a JetBrains Mono line renders in the mono face
  - `isNativeWebSocketAvailable()` (added by Task 2; red until then)
- [ ] **Step 5: Verify on a simulator.**
  - Boot one iPhone simulator and run `bun run ios:sim` from `packages/mobile`.
  - Expected: the build succeeds and GateScreen shows the first four checks green. `bun run --cwd packages/mobile typecheck` passes after a clean `bun install`.
  - Also bundle for Release once (`bunx expo export --platform ios`), to prove Metro resolves `react` and `zustand` to one copy outside dev mode too.
  - Take a screenshot with `agent-device`.
  - If bun's isolated layout breaks a native build or Metro resolution, apply only the per-package fixes Expo documents for isolated installs, and record them in the handoff. If those aren't enough, **stop: gate**.
- [ ] **Step 6: Verify on the iPhone.**
  - Write `scripts/install-device.ts` (args `--udid <id>`, `--configuration Debug|Release`). It runs `bunx expo prebuild --platform ios`, then `xcodebuild -workspace ios/Taskflow.xcworkspace -scheme Taskflow -configuration <c> -destination id=<udid> -allowProvisioningUpdates DEVELOPMENT_TEAM=9SX8S58CA8 build`, then `xcrun devicectl device install app --device <udid> <app path>`.
  - Run it with the iPhone UDID and Debug, then open `com.kuindji.taskflow.mobile` with `agent-device` and take a screenshot.
  - Expected: GateScreen loads from Metro over LAN.
- [ ] **Step 7: Commit:** `feat(mobile): Expo app scaffold that builds in the monorepo`. Leave `ios/` out of git.

### Task 2: Native WebSocket and background grace modules (gate)

- [ ] **Step 1: Write `src/lib/websocket-events.test.ts`** for the pure event mapper that turns native module events (`open`, `message` with a string payload, `close` with `code` and `reason`, `error`) into `MobileWebSocketLike` callbacks:
  - `send` before open throws `Error("socket not open")`.
  - After `close` no further callback fires.
  - A `close` without a code maps to `1006`.
  - `readyState` follows 0 → 1 → 3.
- [ ] **Step 2:** Run `bun test packages/mobile/src/lib/websocket-events.test.ts`. Expected: FAIL.
- [ ] **Step 3: Port `t3-web-socket` to `modules/taskflow-websocket`.**
  - Rename the module and the class from `T3` to `Taskflow`, and keep the MIT header naming the source file and commit.
  - Keep permessage-deflate, the 128 MiB maximum message size, subprotocols, and `protocolClasses = []`. Taskflow's Bun server doesn't enable `perMessageDeflate` today, so v1 runs uncompressed; the module is still the transport for its frame limit and its background behaviour. Turning compression on server-side is a follow-up for the handoff, not part of this gate.
  - Implement `websocket-events.ts`, and in `src/native/websocket.ts` use the module when `requireOptionalNativeModule` finds it, otherwise `new WebSocket(url, protocols)`.
- [ ] **Step 4: Port the background-grace subscriber to `modules/taskflow-background-grace`.** It calls `beginBackgroundTask` on `willResignActive` and ends it on `didBecomeActive` or on expiry. It has no JS API beyond being installed.
- [ ] **Step 5: Verify.**
  - The unit test passes.
  - Rebuild on the simulator. GateScreen's native WebSocket line is green.
  - Start the dev backend sandbox, run `scripts/dev-pair.ts`, and add a GateScreen button that pairs over loopback and sends `SYSTEM_INFO` through `MobileClient` and the native socket. The reply shows `mobileProtocol`, which needs Section 2; if Section 2 isn't done yet, the plain reply is enough.
- [ ] **Step 6: Commit:** `feat(mobile): native WebSocket and background grace modules`. Before committing, `git status --short packages/mobile/modules` lists every Swift file, podspec and `expo-module.config.json` of both modules, and `git check-ignore packages/mobile/modules/taskflow-websocket/ios/TaskflowWebSocketModule.swift` prints nothing.

### Task 3: Colour utilities

- [ ] **Step 1: Write the tests** in `color-utils.test.ts`:
  - `mixColors("#ff0000", "#0000ff", 0.25)` is `"#4000bf"`.
  - `mixColors("#000000", "#ffffff", 1)` is `"#000000"`.
  - `contrastRatio("#000000", "#ffffff")` rounds to `21`.
  - `contrastRatio(x, x)` is `1`.
  - `parseCssColor`: `"#abc"`, `"#aabbcc"`, `"#aabbcc80"`, `"rgb(250, 250, 250)"`, `"rgba(0,0,0,0.5)"`, `"rgb(250 250 250 / 50%)"` parse; `"oklch(0.7 0.1 200)"`, `"var(--x)"` and `""` give `null`.
- [ ] **Step 2:** Run them. Expected: FAIL.
- [ ] **Step 3: Implement** the three in `color-utils.ts`, building on its existing hex parsing.
- [ ] **Step 4:** Run them. Expected: PASS.
- [ ] **Step 5: Commit:** `feat(shared): colour mixing and contrast helpers`.

### Task 4: Mobile theme from Taskflow themes

- [ ] **Step 1: Write `theme-build.test.ts`.**
  - For **every** entry in `bundledThemes`, `buildMobileTheme(source)` has (each text colour checked on the surface it's drawn on):
    - `contrastRatio(foreground, background) >= 4.5`
    - `contrastRatio(cardForeground, card) >= 4.5`
    - `contrastRatio(mutedForeground, background) >= 3` and `contrastRatio(mutedForeground, card) >= 3`
    - `contrastRatio(warning, background) >= 3`
    - `contrastRatio(secondaryForeground, secondary) >= 4.5`
  - `selected` equals `mixColors(accent, background, 0.15)`.
  - For Gruvbox Dark, where `card` equals `background`, `card` is still lifted (`card !== background`).
  - Run every check again with two synthetic imported themes. Every ratio is still met.
    - Grey on grey: `background #777777`, `foreground #888888`, all ANSI `#808080`.
    - Opposite lightness: a light theme, `background #fafafa`, `foreground #222222`, `ansi.black #000000` (so `deriveTheme` makes `card` black), `selection #e0e0e0`. `card` must come out near the background (`contrastRatio(card, background) <= 1.25`).
    - Overrides: the dark Catppuccin source with `overrides: { "--card": "rgb(250, 250, 250)", "--muted-foreground": "oklch(0.7 0.1 200)" }`. The `rgb()` card is read and then pulled back near the background; the unreadable muted foreground falls back to the derived `ansi.brightBlack`. Every ratio is met.
- [ ] **Step 2:** Run it. Expected: FAIL.
- [ ] **Step 3: Implement `buildMobileTheme`.**
  - Map the derived CSS variables to the `MobileTheme` fields.
  - **Card surface:** when `contrastRatio(card, background)` is below 1.05 (Gruvbox) or above 1.25 (a light theme whose `ansi.black` is black), replace `card` with `mixColors(foreground, background, 0.06)`.
  - **Text:** if a text colour misses its floor on its surface, mix it toward `foreground`, or toward black or white (whichever contrasts more with the surface) when `foreground` itself fails, in 10% steps. Stop at the first step that passes. Black or white on a single surface always reaches 4.5:1, so the loop ends.
  - Create `ThemeProvider` and `useTheme`. Use `DEFAULT_THEME_ID` until Section 4 supplies the machine's theme.
- [ ] **Step 4: Verify.**
  - The test passes.
  - GateScreen draws its rows on `card` with `mutedForeground` captions.
  - Screenshots on the simulator with Catppuccin Mocha, Gruvbox Dark and Nordic look legible. Add a dev-only theme cycle button to GateScreen.
- [ ] **Step 5: Commit:** `feat(mobile): theme the app from Taskflow theme tokens`.

### Task 5: Markdown renderer spike

- [ ] **Step 1: Build a `MarkdownProbe` screen.** It's compiled in only when `EXPO_PUBLIC_PROBE=1` is set at bundle time, so it can run in a Release build. It streams a fixed 4 KB reply about 20 times a second. The reply contains headings, lists, inline code, a link, a 30-line fenced TypeScript block and a small table. An on-screen counter shows dropped JS frames: a `requestAnimationFrame` loop counts gaps over 20 ms during a 10 s stream. Try the candidates in the spec's order, and stop at the first one that meets every criterion:
  1. t3code's fork tarball (`apps/mobile/deps/react-native-enriched-markdown-1.2.0-t3.21-cc403e25.tgz` at the pinned commit), copied into `packages/mobile/deps/` with its licence and `t3-fork.json`
  2. `react-native-enriched-markdown` from npm
  3. `marked`'s lexer plus a small renderer of block tokens to RN `Text` and `View`, reusing `splitMarkdownBlocks` from `@taskflow/session-ui/core` so only the last block re-renders while streaming
- [ ] **Step 2: Check each candidate against these criteria.**
  - It installs with `bunx expo install` (or as a plain dependency) under the isolated linker.
  - It builds for iOS.
  - It renders every element above legibly with `MobileTheme` colours.
  - Text is selectable.
  - **Fenced code reaches our renderer:** a fenced block can be drawn by a component of ours (the fork's React block `renderers`, or the block token in option 3), so Section 6's `CodeBlock` with `highlightCode` replaces the library's own code styling. Prove it with a stub that paints the block's background `warningTint`.
  - Streaming on the **iPhone 15 Pro**, in a Release build with `EXPO_PUBLIC_PROBE=1` installed via `install-device.ts`, shows no visible stutter and at most 5 dropped frames per 10 s on the counter.
- [ ] **Step 3: Record the choice** and the measured numbers in `handoff.md` under "Facts". Keep the probe screen, dev-only. Section 6 builds the real renderer.
- [ ] **Step 4: Commit:** `chore(mobile): markdown renderer spike`.

## Done when

- GateScreen is all green on the simulator and on the iPhone.
- The markdown choice is recorded in the handoff.
- The simulator is shut down, and Xcode DerivedData for this app is cleaned if it isn't needed for Section 4 the same day.
- The handoff lists every fix that the monorepo build needed.
