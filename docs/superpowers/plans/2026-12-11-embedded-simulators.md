# Embedded Simulators Implementation Plan

**Goal:** Let agents open an iOS Simulator or Android Emulator inside a Taskflow tab via `taskflow-cli sim open`, interact with the device via standard tools using its returned `deviceId`, let the user view and interact with the live device inside the tab, and shut down the simulator automatically when the tab closes.

**Scope:** Agent-driven only. No manual "open simulator" menu or button in the Taskflow UI.

**Architecture:**
- **Unified stream:** Both iOS and Android run headless with no external simulator window. `packages/backend` owns each running simulator and streams compressed frames over an authenticated WebSocket at `/sim/:tabId/stream`.
- **iOS driver (macOS):** Reserves the UDID across host Taskflow instances via an atomic lockfile, rejects already-booted simulators so Taskflow never hijacks another workflow's device, boots headless via `xcrun simctl boot <udid>`, and runs a small bundled Swift helper (`taskflow-sim-ios`) that dynamically loads `CoreSimulator.framework` and `SimulatorKit.framework`, reacquires the primary `IOSurface` per tick, Metal-encodes JPEG frames on seed or surface changes, and injects touch, scroll, key, and hardware button events via `SimDeviceLegacyHIDClient` and `IndigoHID`.
- **Android driver (macOS, Linux, Windows):** Reserves free console/ADB and gRPC ports for the full process lifetime, launches `emulator -avd <name> -no-window -no-audio -no-boot-anim -no-snapshot-save -port <console> -grpc <grpc> -grpc-use-token`, discovers the spawned process's gRPC bearer token fail-closed, waits until the guest is booted and ADB reports `device`, and talks to `EmulatorController` over `node:http2` using a zero-dependency minimal protobuf codec (`streamScreenshot` PNG frames with auto-reconnect on stream drop, `sendTouch` mapped through explicit display-to-physical rotation geometry, `sendKey`, `setPhysicalModel`, `setVmState(SHUTDOWN)`).
- **UI:** A new `"sim"` tab type carrying its originating `backendId`, synced via a shared registry-tab reconciliation helper from `MSG.SIM_TABS_LIST` into workspace tabs, rendered by `SimPane` onto a DPR-scaled `<canvas>` using `createImageBitmap`, with pointer, scroll, keyboard, and hardware button forwarding. Closing the tab calls `MSG.SIM_TAB_CLOSE` on the tab's originating backend, which shuts down the simulator.

**Worktree:** `/Users/kuindji/Projects/taskflow/.worktrees/embed-simulators-in-app` on branch `task/embed-simulators-in-app`.

## Plan sections

Each section lives in `2026-12-11-embedded-simulators/` and is sized to run in its own session. Read `2026-12-11-embedded-simulators/handoff.md` before starting a section and update it when finished.

| # | Section | File | Depends on |
|---|---|---|---|
| 1 | Shared types, `TabScope` reuse, and macOS Swift helper | `01-shared-and-ios-helper.md` | None |
| 2 | Backend simulator drivers (iOS + Android gRPC + shared HID keymap) | `02-sim-drivers.md` | 1 |
| 3 | `SimTabService`, `/sim/:tabId/stream` gateway, HTTP/WS API, cleanup & graceful quit | `03-backend-service-and-api.md` | 1, 2 |
| 4 | UI store, shared tab sync, `SimPane` viewer/input, multi-backend close wiring | `04-ui-sim-pane.md` | 1, 3 |
| 5 | CLI (`taskflow-cli.sh` + `taskflow-cli-bin.ts`), command doc, agent prompt | `05-cli-and-agent-skill.md` | 3, 4 |
| 6 | Isolated end-to-end verification, live iOS/Android check, packaging check, Codex review | `06-verify.md` | all |

## Cross-section contracts

### Shared types (`packages/shared/src/types/sim-tab.ts`, `tab-scope.ts`)

- `TabScope`: `{ kind: "task"; taskId: string } | { kind: "project"; projectId: string } | { kind: "master" }`. Re-exported as `BrowserTabScope` and `SimTabScope`.
- `SimPlatform`: `"ios" | "android"`.
- `SimTabState`: `"booting" | "ready" | "error" | "closed"`.
- `SimRotation`: `0 | 1 | 2 | 3` (`0` = 0 deg portrait, `1` = 90 deg, `2` = 180 deg, `3` = 270 deg).
- `SimTab`: `{ id, scope, platform, label, deviceName, deviceTarget, deviceId, state, error?, width, height, rotation, createdAt }`.
- `SimDeviceInfo`: `{ platform, id, name, runtime?, state: "booted" | "shutdown" }`.
- `SimTabListResponse`: `{ tabs: SimTab[] }`.
- `SimTabOpenPayload`: `{ scope: TabScope; platform: SimPlatform; device: string; label?: string }`.
- `SimTabClosePayload`: `{ id: string }`.
- `SimInputMessage`: discriminated union:
  - `{ type: "touch"; action: "down" | "move" | "up"; x: number; y: number; geometryEpoch: number }`
  - `{ type: "scroll"; x: number; y: number; deltaX: number; deltaY: number; geometryEpoch: number }`
  - `{ type: "button"; button: "home" | "back" | "lock" | "volume-up" | "volume-down" | "app-switch" }`
  - `{ type: "key"; action: "down" | "up"; code: string; key: string }`
  - `{ type: "text"; text: string }`
  - `{ type: "rotate"; direction: "left" | "right" }`
- `MSG` additions in `packages/shared/src/constants.ts`:
  - `SIM_TABS_LIST: "sim:tabs:list"` (WS request and broadcast)
  - `SIM_TAB_CLOSE: "sim:tab:close"` (WS request)

### Binary stream wire format (`/sim/:tabId/stream`)

- Authenticated via existing `checkRequest` and `upgradeHeaders` in `packages/backend/src/ws/auth.ts` (`Sec-WebSocket-Protocol: taskflow, taskflow.auth.<token>`).
- **Server -> Client binary frame (`SIM_FRAME_HEADER_BYTES = 14`):**
  - Byte 0: format (`0` = `image/jpeg`, `1` = `image/png`)
  - Byte 1: `SimRotation` (`0 | 1 | 2 | 3`)
  - Bytes 2..5: `uint32be` `geometryEpoch` (increments whenever display width, height, or rotation changes)
  - Bytes 6..9: `uint32be` encoded image width
  - Bytes 10..13: `uint32be` encoded image height
  - Bytes 14..N: raw image bytes
- **Server -> Client text frame:** JSON `{ type: "state", state: SimTabState, width: number, height: number, rotation: SimRotation, geometryEpoch: number, deviceId: string, error?: string }`.
- **Client -> Server text frame:** JSON `SimInputMessage`.

### HTTP endpoints (`packages/backend/src/api/routes/sim-routes.ts`)

- `GET /api/sim/devices[?platform=ios|android]` -> `{ devices: SimDeviceInfo[] }`
- `POST /api/sim/tabs` -> `{ tab: SimTab }` with 201 (body `{ platform, device, label?, scope? }`, 120s server timeout)
- `GET /api/sim/tabs[?scope=...]` -> `{ tabs: SimTab[] }`
- `DELETE /api/sim/tabs/:id` -> `{ success: true }` (30s server timeout)
- `POST /api/system/shutdown` -> `{ ok: true }` (triggers graceful backend `shutdown()`, including `simTabService.closeAll()`, for cross-platform Electron and TUI quit)
