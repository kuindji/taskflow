# Section 2: Backend simulator drivers

**Goal:** Implement the cancellable driver interface, shared DOM-to-USB-HID keymap, cross-instance iOS UDID locking and driver, Android port reservation, fail-closed gRPC token discovery, minimal protobuf client, rotation-aware touch mapping, and unit tests.

## Files to create

All files live under `packages/backend/src/services/sim/`:

1. `types.ts`:
   - `SimFrame`: `{ format: 0 | 1; rotation: SimRotation; geometryEpoch: number; width: number; height: number; data: Uint8Array }`.
   - `SimDriverHandle` (created synchronously before `start()` so listeners and cancellation attach before async boot begins):
     - `onFrame(cb: (frame: SimFrame) => void): () => void`
     - `onStateChange(cb: (state: SimTabState, info?: { deviceId?: string; width?: number; height?: number; rotation?: SimRotation; error?: string }) => void): () => void`
     - `start(): Promise<{ deviceId: string; width: number; height: number; rotation: SimRotation }>`
     - `sendInput(msg: SimInputMessage): Promise<void>`
     - `shutdown(opts?: { deadlineMs?: number }): Promise<void>` (idempotent; safe to call before, during, or after `start()`; a subsequent call with an earlier `deadlineMs` tightens the active shutdown's timer so an already-closing driver escalates within a shared backend-quit deadline)
   - `SimTabInputError`, `SimTabNotFoundError`, `SimTabConflictError`, `SimUnavailableError`.

2. `input-queue.ts`:
   - Pure async FIFO serializer per driver/session.
   - Guarantees strict ordering of `down`, `move`, `up`, `button`, `key`, `text`, `rotate`.
   - Coalesces consecutive queued `touch: move` messages into the latest `move` while never dropping `down`, `up`, or discrete events.
   - Cancels pending queue cleanly on teardown.

3. `hid-keymap.ts`:
   - Shared mapping from W3C `KeyboardEvent.code` to standard USB HID Usage IDs (Usage Page 0x07).
   - Pure helper `domCodeToUsbHidUsage(code: string): number | null`.

4. `ios-lock.ts`:
   - Cross-instance host lock for iOS UDID ownership in `join(tmpdir(), "taskflow-sim-locks", `${udid}.lock`)`.
   - Acquires atomically with `open(..., O_CREAT | O_EXCL | O_WRONLY)` writing `{ pid, instanceId, tabId, acquiredAt }`.
   - If lockfile exists, checks liveness via `process.kill(lock.pid, 0)`: if the owning PID is dead (`ESRCH`), atomically removes stale lock and retries once; if alive, throws `SimTabConflictError`.
   - `release()` deletes the lockfile ONLY if it still belongs to the same `tabId`. Released ONLY after `simctl shutdown` completes.

5. `ios-devices.ts`:
   - `listIosDevices()`: macOS only (`[]` on other OSes). Runs `xcrun simctl list devices available -j` and maps to `SimDeviceInfo[]`.
   - `resolveIosDevice(query: string)`: exact UDID match first (case-insensitive), then exact device name (case-insensitive). Ambiguous names throw `SimTabInputError` listing candidate UDIDs and runtimes.
   - `resolveIosHelperPath()`: checks sibling of `process.execPath` (`taskflow-sim-ios`), then `packages/backend/dist/taskflow-sim-ios`, then `packages/backend/dist/<arch>/taskflow-sim-ios`.

6. `ios-driver.ts`:
   - **Ownership rule (never hijack another workflow's simulator):**
     - Acquires `ios-lock` for `udid`.
     - Checks live state via `xcrun simctl list devices -j`: if already `Booted`, releases lock and throws `SimTabConflictError("Simulator is already booted outside Taskflow")`.
     - Boots headless via `xcrun simctl boot <udid>`. If boot fails (including racing with an external boot returning `Unable to boot device in current state: Booted`), sets `ownedBoot = false`, releases lock, and throws `SimTabConflictError` (or error). Sets `ownedBoot = true` ONLY when our `simctl boot` exits 0.
   - **Helper process:**
     - Spawns `taskflow-sim-ios <udid>` with piped `stdin`, `stdout`, `stderr`.
     - Parses `TFSM` framed packets across arbitrary chunk boundaries (16 MB max packet cap).
     - Tracks `geometryEpoch` (increments whenever encoded `width` or `height` changes) and emits `SimFrame` with `format: 0`, `rotation: 0`.
     - Serializes input commands through `input-queue.ts`, rejecting/dropping stale-epoch `touch: move` if needed and translating `key` via `domCodeToUsbHidUsage`.
   - **Teardown (`shutdown({ deadlineMs })`):**
     - Idempotent, safe during `start()` (cancels in-flight boot/wait), and honors an updated earlier `deadlineMs` if `closeAll()` begins while a normal close is already in flight.
     - Closes helper `stdin`, stops helper process via `process-stopper.ts` with a bounded timeout (`min(1500ms, remaining / 2)` escalating `SIGTERM -> SIGKILL`).
     - If `ownedBoot === true`, runs `xcrun simctl shutdown <udid>` with an explicit subprocess timeout bounded by remaining `deadlineMs` (default normal timeout 8s; tightened under quit deadline), ignoring already-shutdown exit codes.
     - Releases `ios-lock` ONLY after `simctl shutdown` finishes.
   - If the helper exits unexpectedly (crash or external `simctl shutdown`), notifies `onStateChange("closed")` so `SimTabService` invokes the unified teardown path.

7. `android-devices.ts`:
   - Resolves `emulator` and `adb` binaries from `PATH`, `ANDROID_HOME`, `ANDROID_SDK_ROOT`, and standard macOS/Linux/Windows SDK locations.
   - `listAndroidDevices()`: runs `emulator -list-avds` and checks running `adb devices` + `adb -s <serial> emu avd name` to populate `state: "booted" | "shutdown"`. Returns `[]` cleanly when Android SDK is absent.
   - **Port reservation pool (`AndroidPortPool`):**
     - Tracks in-flight and active `(consolePort, adbPort = consolePort + 1, grpcPort)` reservations in memory across all concurrent opens.
     - Picks an even `consolePort` in `5554..5584` not reserved, not in `adb devices`, and with both `consolePort` and `consolePort + 1` bind-tested free on loopback; picks a free loopback `grpcPort` not reserved.
     - Releases reserved ports ONLY when the spawned emulator process has exited.

8. `android-grpc.ts`:
   - Pure TypeScript minimal protobuf wire encoder/decoder + `node:http2` gRPC client for `android.emulation.control.EmulatorController`:
     - `getStatus` -> `{ version, booted, lcdWidth, lcdHeight }` (reads `hw.lcd.width` and `hw.lcd.height` from `EmulatorStatus.hardwareConfig` entries!)
     - `streamScreenshot(ImageFormat { format: PNG, width, height })` -> async stream of `{ width, height, rotation: SimRotation, png: Uint8Array }`
     - `sendTouch(TouchEvent)`
     - `sendKey(KeyboardEvent)`
     - `setPhysicalModel(PhysicalModelValue { target: ROTATION, value: [0, 0, degrees] })`
     - `setVmState(VmRunState { state: SHUTDOWN })`
   - Parses `grpc-status` and `grpc-message` HTTP/2 trailers properly and throws structured gRPC errors on non-zero status (`UNAUTHENTICATED`, `UNAVAILABLE`, etc.).
   - Always attaches `authorization: Bearer <token>` on every request when token is provided (required by `android-driver.ts`).

9. `android-geometry.ts`:
   - Pure coordinate transform helper `mapAndroidDisplayToPhysical(u: number, v: number, rotation: SimRotation, physW: number, physH: number): { x: number; y: number }`:
     - Maps normalized `[0..1] x [0..1]` display coordinates (matching the rotated screenshot shown on the canvas) back into Android's unrotated physical framebuffer coordinates `(0..physW-1, 0..physH-1)` for all 4 `SkinRotation` values (`0=PORTRAIT, 1=LANDSCAPE, 2=REVERSE_PORTRAIT, 3=REVERSE_LANDSCAPE`).
     - Verified empirically against Android Emulator in all 4 orientations!

10. `android-driver.ts`:
    - Validates AVD exists and is not already booted externally (`listAndroidDevices()`).
    - Acquires `(consolePort, grpcPort)` from `AndroidPortPool` (`deviceId = "emulator-<consolePort>"`). Retries port allocation up to 2 times if the emulator exits immediately with a port-in-use error.
    - Spawns `emulator -avd <avd> -port <consolePort> -grpc <grpcPort> -grpc-use-token -no-window -no-audio -no-boot-anim -no-snapshot-save` with `ANDROID_EMULATOR_WAIT_TIME_BEFORE_KILL=3`.
    - **Fail-closed discovery & auth:**
      - Watches stdout/stderr for `Advertising in: <iniPath>` AND checks the platform discovery directory for BOTH `pid_<pid>.ini` and `pid_<pid>_info.ini`.
      - Parses `grpc.port` and `grpc.token`; verifies `grpc.port === grpcPort` and `grpc.token` is non-empty. Fails closed (shuts down emulator and rejects `start()`) if discovery or token is missing after timeout.
    - **Ready handshake:**
      - Connects `AndroidGrpcClient` with the discovered bearer token.
      - Polls `getStatus()` until `booted === true` AND verifies `adb -s emulator-<consolePort> get-state` returns `"device"` (overall startup budget up to 90s, abortable immediately if `shutdown()` is called during boot!).
      - Captures physical framebuffer size `(physW, physH)` from `hardwareConfig` (`hw.lcd.width` / `hw.lcd.height`, fallback unscaled `getScreenshot(0, 0)` in portrait).
    - **Streaming, auto-reconnect, and unexpected process exit:**
      - Opens `streamScreenshot` requesting bounded PNG dimensions (e.g. `maxDim = 960` preserving orientation).
      - Maintains a small map of recent `geometryEpoch -> { rotation, width, height }` (last 4 epochs) so touches arriving from the UI use the exact rotation of the frame the user saw!
      - If `streamScreenshot` terminates unexpectedly while the emulator child process is still alive and `!closing`, reopens `streamScreenshot` with backoff (up to 5 attempts) before surfacing an error.
      - Watches `child.exited`: if the emulator process exits unexpectedly at any point while `!closing`, immediately cancels any stream reconnect loop, closes the gRPC client, releases reserved ports, and notifies `onStateChange("closed")` so `SimTabService` runs `teardown(session)`, removes the tab, and releases the AVD reservation.
    - **Input mapping (serialized through `input-queue.ts`):**
      - `touch`: looks up `rotation` for `msg.geometryEpoch` (falls back to current rotation; drops stale `move` from old epoch), transforms via `mapAndroidDisplayToPhysical`, sends `sendTouch` (`pressure: 1` for down/move, `pressure: 0` for up).
      - `scroll`: translates wheel delta into a serialized 4-step touch swipe using the same geometry transform.
      - `button`: maps `home -> "GoHome"`, `back -> "GoBack"`, `app-switch -> "AppSwitch"`, `lock -> "Power"`, `volume-up -> "AudioVolumeUp"`, `volume-down -> "AudioVolumeDown"` via `sendKey({ eventType: keypress, key })`.
      - `key`: sends `sendKey({ eventType: keydown | keyup, key })`.
      - `text`: sends `sendKey({ text })` in chunks <= 256 chars.
      - `rotate`: tracks current angle (`0 | 90 | 180 | 270`), steps by +/-90 deg via `setPhysicalModel(ROTATION, [0, 0, angle])`.
    - **Teardown (`shutdown({ deadlineMs })`):**
      - Idempotent, safe during `start()`, and supports tightening the active grace timer if a second call passes an earlier `deadlineMs` (e.g., backend quit arriving during an in-flight tab close).
      - Aborts `streamScreenshot`, sends `setVmState(SHUTDOWN)` with an explicit RPC timeout (`min(1500ms, remaining / 3)`), waits for graceful process exit up to `min(4000ms, remaining - 1500ms)` (default normal close 4000ms; tightened under quit deadline so escalation still has room), then invokes `process-stopper.ts` PID-checked termination (`SIGTERM` -> bounded wait -> `SIGKILL`) with confirmed exit before the deadline, and releases reserved ports only after process exit.

## Tests

- `packages/backend/tests/services/sim/hid-keymap.test.ts`
- `packages/backend/tests/services/sim/input-queue.test.ts` (strict ordering, move coalescing, never drops up/down)
- `packages/backend/tests/services/sim/ios-lock.test.ts` (exclusive lock, live PID conflict, stale dead-PID recovery, owner-only release)
- `packages/backend/tests/services/sim/android-geometry.test.ts` (asymmetric test points across all 4 rotations)
- `packages/backend/tests/services/sim/android-grpc.test.ts` (wire-byte fixtures verified against `emulator_controller.proto`, mock HTTP/2 gRPC server testing `getStatus`, `streamScreenshot` multi-chunk framing, `sendTouch`, `sendKey`, `setPhysicalModel`, `setVmState`, Bearer token header, and non-zero `grpc-status` trailer errors)
- `packages/backend/tests/services/sim/ios-driver.test.ts` (`TFSM` chunk parser, 16 MB cap, device resolution, already-booted rejection, competing-boot no-shutdown safety, shutdown during boot, idempotent shutdown)
- `packages/backend/tests/services/sim/android-driver.test.ts` (port pool reservation/release, `pid_<pid>.ini` and `pid_<pid>_info.ini` token parsing, fail-closed missing token, `streamScreenshot` reconnect while process alive, shutdown during boot, teardown fallback)

## Verification

- `bun test packages/backend/tests/services/sim` passes.
- `bun run --filter @taskflow/backend typecheck` passes.
