# Handoff: Embedded Simulators

## Current status

- **Branch / worktree:** `task/embed-simulators-in-app` at `/Users/kuindji/Projects/taskflow/.worktrees/embed-simulators-in-app`
- **Plan review:** Rounds 1–3 complete with Codex (`gpt-6.2-sol`); all findings resolved. Ready for Section 1 implementation.
- **Completed sections:** None yet
- **Next section:** Section 1 (`01-shared-and-ios-helper.md`)

## Verified environment facts

- **Xcode 27.2** at `/Applications/Xcode.app/Contents/Developer`.
  - `CoreSimulator.framework` lives at `/Library/Developer/PrivateFrameworks/CoreSimulator.framework/CoreSimulator`.
  - `SimulatorKit.framework` lives at `<devDir>/../SharedFrameworks/SimulatorKit.framework/SimulatorKit` (fallback `<devDir>/Library/PrivateFrameworks/SimulatorKit.framework/SimulatorKit` for older Xcode).
  - Booted `SimDevice.io.ioPorts` returns `ROCKRemoteProxy` objects, so KVC `value(forKey:)` fails; declare `@objc protocol` interfaces in Swift and cast ports/descriptors through them.
  - Primary screen port has `portIdentifier == "com.apple.framebuffer.display"` and `state.displayClass == 0` with `SimDisplayIOSurfaceRenderable.framebufferSurface`.
  - `IOSurfaceGetID(surface)` + `IOSurfaceGetSeed(surface)` detect both surface replacement and frame updates at ~0% idle CPU when reacquiring `framebufferSurface` each tick.
  - `SimulatorKit.SimDeviceLegacyHIDClient` (`initWithDevice:error:`, `sendWithMessage:freeWhenDone:completionQueue:completion:`) accepts messages built by `IndigoHIDMessageForMouseNSEvent`, `IndigoHIDMessageForButton`, `IndigoHIDMessageForKeyboardArbitrary`, and `IndigoHIDMessageForScrollEvent`.
- **Android Emulator 36.5.10.0** at `/opt/homebrew/share/android-commandlinetools/emulator/emulator`.
  - Headless flags verified: `-no-window -no-audio -no-boot-anim -no-snapshot-save -port <console> -grpc <grpc> -grpc-use-token` with `ANDROID_EMULATOR_WAIT_TIME_BEFORE_KILL=3`.
  - `EmulatorController` gRPC over Bun's `node:http2` works with zero external packages (`getStatus`, `streamScreenshot` PNG, `sendTouch`, `sendKey`, `setPhysicalModel`, `setVmState(SHUTDOWN)` exits cleanly in ~1s).
  - `KeyboardEvent` accepts W3C DOM `key` strings directly including `"GoHome"`, `"GoBack"`, `"AppSwitch"`, `"Power"`, `"AudioVolumeUp"`, `"AudioVolumeDown"`, plus `text`.
  - `-grpc-use-token` writes `grpc.token=<token>` into the discovery `.ini` file logged via `Advertising in: <path>` (or `pid_<pid>.ini` / `pid_<pid>_info.ini`), requiring `authorization: Bearer <token>`.
- **Repo constraints:**
  - Always use `bun`, never `npm`/`yarn`.
  - No `as any`, no unused exports, no disabling oxlint rules, no co-authored-by in commits.
  - UI icons must use `PenIcon` (never import `lucide-react` directly in pane components; `no-lucide.test.ts` enforces this).
  - Restore `bun.lock` if unchanged by our work so we do not commit unrelated lockfile churn.
  - `electron/entitlements.inherit.mac.plist` already enables `com.apple.security.cs.disable-library-validation`.
  - Reuse `packages/backend/src/services/process-stopper.ts` for PID-checked process-tree teardown.

## Section log

- Section 1: not started
- Section 2: not started
- Section 3: not started
- Section 4: not started
- Section 5: not started
- Section 6: not started
