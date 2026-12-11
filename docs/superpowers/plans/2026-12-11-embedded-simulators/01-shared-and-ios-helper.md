# Section 1: Shared types, `TabScope` reuse, and macOS Swift helper

**Goal:** Define shared simulator tab and stream contracts, deduplicate `TabScope`, and implement the macOS Swift iOS simulator bridge (`taskflow-sim-ios`) with dual-architecture build and Electron packaging integration.

## Tasks

### 1.1 Deduplicate `TabScope` and add `sim-tab.ts` in `packages/shared`

- Create `packages/shared/src/types/tab-scope.ts`:
  - Export `TabScope = { kind: "task"; taskId: string } | { kind: "project"; projectId: string } | { kind: "master" }`.
- Update `packages/shared/src/types/browser-tab.ts`:
  - Import `TabScope` and re-export `export type BrowserTabScope = TabScope;`.
- Create `packages/shared/src/types/sim-tab.ts`:
  - Export `SimPlatform`, `SimTabState`, `SimRotation` (`0 | 1 | 2 | 3`), `SimTabScope` (alias of `TabScope`), `SimTab`, `SimDeviceInfo`, `SimTabListResponse`, `SimTabOpenPayload`, `SimTabClosePayload`, `SimInputMessage`, `SimStreamStateEvent`.
  - Export binary frame header constants (`SIM_FRAME_HEADER_BYTES = 14`, `SIM_FRAME_FORMAT_JPEG = 0`, `SIM_FRAME_FORMAT_PNG = 1`) and pure helpers:
    - `encodeSimFrame(header: { format: 0 | 1; rotation: SimRotation; geometryEpoch: number; width: number; height: number }, payload: Uint8Array): Uint8Array`
    - `decodeSimFrame(bytes: Uint8Array): { format: 0 | 1; rotation: SimRotation; geometryEpoch: number; width: number; height: number; payload: Uint8Array } | null`
- Re-export `tab-scope.ts` and `sim-tab.ts` from `packages/shared/src/index.ts`.
- Add `SIM_TABS_LIST: "sim:tabs:list"` and `SIM_TAB_CLOSE: "sim:tab:close"` to `MSG` in `packages/shared/src/constants.ts`.
- Add unit tests in `packages/shared/src/types/sim-tab.test.ts` covering encode/decode round-trip, rotation/epoch fields, invalid format/rotation bytes, and truncated buffers.

### 1.2 Implement macOS Swift helper `packages/backend/native/taskflow-sim-ios.swift`

- Single-file Swift CLI taking `<udid>` as argument (`--max-dim <px>` default `960`, `--fps <n>` default `30`, `--quality <0..1>` default `0.8`).
- Runtime framework loading:
  - Resolve developer dir from `DEVELOPER_DIR` env, `xcode-select -p` subprocess, or fallback `/Applications/Xcode.app/Contents/Developer`.
  - `dlopen` `/Library/Developer/PrivateFrameworks/CoreSimulator.framework/CoreSimulator`.
  - `dlopen` `SimulatorKit.framework` trying `<devDir>/../SharedFrameworks/SimulatorKit.framework/SimulatorKit` first, then `<devDir>/Library/PrivateFrameworks/SimulatorKit.framework/SimulatorKit`.
- Device and display attachment:
  - Look up `SimDevice` in `SimServiceContext.sharedServiceContextForDeveloperDir:error:` -> `defaultDeviceSetWithError:` -> `devicesByUDID`.
  - Verify booted (`state == 3`); fail with clear stderr message and non-zero exit if not found or not booted.
  - Encapsulate display port discovery in a helper `findDisplayDescriptor(device)` that scans `device.io.ioPorts` via `@objc protocol` wrappers (never KVC on `ROCKRemoteProxy`) for `portIdentifier == "com.apple.framebuffer.display"` with `state.displayClass == 0` (fallback first port responding to `framebufferSurface`).
  - Create `SimulatorKit.SimDeviceLegacyHIDClient` via `initWithDevice:error:`.
- Surface reacquisition, geometry publication, and framing protocol on `stdout`:
  - Packet format (unbuffered POSIX `write` loop handling partial writes and `EINTR`):
    - 4-byte magic `"TFSM"`
    - 1-byte kind (`0 = jpeg frame`, `1 = json event`)
    - 4-byte `uint32be` encoded width
    - 4-byte `uint32be` encoded height
    - 4-byte `uint32be` payload length
    - payload bytes
  - 30Hz `DispatchSourceTimer` on a dedicated serial queue:
    - First checks `device.state`: if `!= 3` (no longer Booted), emits `{"type":"closed"}` and exits 0.
    - Reacquires `surfRenderable.framebufferSurface` on **every** tick. If the descriptor or surface is temporarily nil (e.g., during display reset or rotation), tries `findDisplayDescriptor(device)` again; if unavailable for >10 consecutive seconds after ready, emits `{"type":"error","message":"Display surface lost"}` and exits 1.
    - Tracks `(lastSurfaceId: IOSurfaceID, lastSeed: UInt32, lastWidth: Int, lastHeight: Int)`.
    - Whenever `surfaceId != lastSurfaceId || seed != lastSeed || width != lastWidth || height != lastHeight`:
      - Encodes `CIImage(ioSurface:)` scaled so `max(w, h) <= maxDim` via Metal `CIContext` to JPEG.
      - If this is the first frame, emits `{"type":"ready","width":<encodedW>,"height":<encodedH>}` before the first JPEG packet (if no surface appears within 15s of startup, emits error and exits 1).
      - Emits JPEG frame packet with the encoded pixel width and height.
- Input command loop on `stdin` (background `DispatchQueue` reading newline-delimited JSON lines):
  - `{"type":"touch","action":"down"|"move"|"up","x":0.5,"y":0.5}` -> `IndigoHIDMessageForMouseNSEvent` (`eventType`: 1=down, 6=drag, 2=up, `target = 0x32`). Clamps `x`/`y` to `[0, 1]`. Note: iOS `IndigoHIDMessageForMouseNSEvent` takes normalized screen coordinates matching the displayed surface orientation.
  - `{"type":"scroll","x":0.5,"y":0.5,"deltaX":0,"deltaY":-40}` -> synthesizes a smooth 5-step touch drag centered at `(x, y)` (or `IndigoHIDMessageForScrollEvent` if empirically verified in smoke check; fallback touch drag works universally across all UIKit/SwiftUI scroll views).
  - `{"type":"button","button":"home"|"lock"|"volume-up"|"volume-down"}` -> `IndigoHIDMessageForButton` down + 50ms + up (`0=home`, `1=lock`, `2=volume-up`, `3=volume-down`, `target = 0x32`).
  - `{"type":"key","action":"down"|"up","usage":<uint32>}` -> `IndigoHIDMessageForKeyboardArbitrary(usage, action == "down" ? 1 : 2)`.
  - `{"type":"text","text":"..."}` -> translates printable ASCII into HID key events (with Shift usage `0xE1` for uppercase/shifted symbols), and for non-ASCII falls back cleanly to `xcrun simctl pbcopy` + Cmd+V.
  - EOF on `stdin` or `SIGTERM`/`SIGINT` -> exits cleanly with code 0.

### 1.3 Build scripts and Electron packaging

- Add `packages/backend/scripts/build-sim-ios.mjs`:
  - Skips cleanly (exits 0) on non-macOS platforms.
  - Maps Node/Electron arch names explicitly to Swift target triples:
    - `"arm64"` -> `"arm64-apple-macos13.0"`
    - `"x64"` -> `"x86_64-apple-macos13.0"`
  - Keeps output paths aligned with `electron/package.json`:
    - Dev mode (`--dev` or default): `packages/backend/dist/taskflow-sim-ios` (host arch)
    - Packaged mode (`arm64`, `x64`, `all`): `packages/backend/dist/<arch>/taskflow-sim-ios`
- Call `build-sim-ios.mjs` from `packages/backend/scripts/build-macos-bin.mjs` for each requested architecture.
- Add `"build:sim-ios": "bun run scripts/build-sim-ios.mjs"` in `packages/backend/package.json` and run it from `packages/backend`'s `build` script (no-op on non-macOS).
- Add `taskflow-sim-ios` to `mac.extraResources` in `electron/package.json`:
  - `{ "from": "../packages/backend/dist/${arch}/taskflow-sim-ios", "to": "backend/taskflow-sim-ios" }`.

## Verification

- `bun test packages/shared` passes.
- `bun run --filter @taskflow/shared typecheck` passes.
- `cd packages/backend && bun run scripts/build-sim-ios.mjs all` builds both `dist/arm64/taskflow-sim-ios` and `dist/x64/taskflow-sim-ios` (verify architectures with `lipo -info`).
- Smoke check on one booted iOS simulator confirms `ready` + `TFSM` JPEG frames stream, tap/drag/scroll/keyboard/home input affect guest behavior, and `stdin` EOF exits 0; immediately shut down the simulator afterward.
