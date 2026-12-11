# Section 6: Isolated end-to-end verification, packaging check, and final review

**Goal:** Verify full build, tests, lint, typecheck, dual-arch macOS Swift sidecar packaging, isolated live iOS and Android flows (including observable input effects, rotation, and cleanup), and complete an independent Codex code review.

## Automated checks

1. Restore `bun.lock` if unchanged by our dependencies (`git checkout -- bun.lock`).
2. Run:
   - `cd packages/backend && bun run scripts/build-sim-ios.mjs all` and verify `lipo -info` on both `dist/arm64/taskflow-sim-ios` and `dist/x64/taskflow-sim-ios`.
   - `bun run typecheck`
   - `bun run lint`
   - `bun test`
   - `bun run build`

## Packaging / signing check (macOS)

- Run `bun run package` (with `SKIP_NOTARIZE=true`) and verify:
  - `taskflow-sim-ios` exists inside the packaged `.app/Contents/Resources/backend/taskflow-sim-ios`.
  - `codesign -dv --entitlements -` confirms valid signature and `com.apple.security.cs.disable-library-validation`.
  - Clean up the temporary `electron/release` output afterward to keep disk usage lean.

## Isolated live integration verification (one simulator at a time)

Start a temporary backend with:
- `TASKFLOW_CONFIG_DIR="$TMP_CFG"` (temporary absolute directory)
- `TASKFLOW_PORT_FILE="$TMP_CFG/port.json"` (explicit handshake file path inside `$TMP_CFG`, since `TASKFLOW_CONFIG_DIR` alone does not move the spawn handshake)
- `TASKFLOW_DEV_PORT=<freePort>`
- `TASKFLOW_UI_ORIGINS="http://localhost:<uiPort>"`

This guarantees the active Taskflow instance, its port file, and its live data are NEVER touched. Always clean up `$TMP_CFG` and any device/process started by this run in a `trap`.

Before invoking any CLI command in the smoke run, explicitly `unset TASKFLOW_API_URL TASKFLOW_API_TOKEN TASKFLOW_TASK_ID TASKFLOW_PROJECT_ID TASKFLOW_SESSION_ID` and export `TASKFLOW_API_URL="http://127.0.0.1:<port>"` and `TASKFLOW_API_TOKEN="<token>"` read directly from `$TASKFLOW_PORT_FILE`, invoking the worktree's `taskflow-cli.sh` / built `taskflow-cli` binary directly. Start the standalone dev UI on `<uiPort>` with `VITE_BACKEND_PORT="<port>"` and `VITE_BACKEND_TOKEN="<token>"` so the renderer attaches to that exact isolated backend.

Assert ONLY against the specific `UDID`, `adbSerial`, and child `PID` created by this run (never assert host-wide zero simulators).

1. **iOS end-to-end (CLI + live `SimPane` UI interaction + tab-strip close):**
   - `taskflow-cli sim devices --ios` lists available simulators; pick a Shutdown simulator (`TARGET_UDID`).
   - Create a temporary project and task in the isolated backend and load the dev UI connected to it.
   - Run `taskflow-cli --task "$TASK_ID" sim open --ios "$TARGET_UDID"`: confirms headless boot (`Simulator.app` NOT launched), returns `{ tab }` with `deviceId == TARGET_UDID`, and the tab appears automatically in `SimPane` drawing live frames on `<canvas>`.
   - Confirm duplicate `taskflow-cli sim open --ios "$TARGET_UDID"` exits 1 with 409 on stderr and empty stdout.
   - Interact directly through `SimPane` (click/drag on `<canvas>`, Home toolbar button, keyboard input) and verify visible guest response (subsequent frame pixels change).
   - Close the tab from the UI tab strip (`×` button), verifying `xcrun simctl list devices -j` reports `TARGET_UDID` is `Shutdown` and the helper PID exited.
   - Re-open in the task, archive the task, and verify `TARGET_UDID` shuts down automatically.

2. **Android end-to-end (CLI + rotated touch + launcher-owned graceful quit):**
   - `taskflow-cli sim devices --android` lists available AVDs; pick a Shutdown AVD (`TARGET_AVD`).
   - `taskflow-cli sim open --android "$TARGET_AVD"` launches headless emulator, returns `{ tab }` with `deviceId == "emulator-<port>"`, and `adb -s "$SERIAL" get-state` immediately prints `device`.
   - Verify unauthenticated gRPC call to the emulator's gRPC port is rejected (`UNAUTHENTICATED`).
   - Connect authenticated WS to `/sim/<tabId>/stream`: confirm valid PNG frames arrive.
   - Test `button: "home"`, `touch` across portrait and rotated orientations (`rotate: "right"` -> verify frame orientation changes -> tap asymmetric target -> restore portrait), and disconnect mid-drag (verify held touch is released cleanly).
   - Exercise graceful quit through both `POST /api/system/shutdown` and launcher-owned backend shutdown (Electron `stopBackendGracefully` / TUI `BackendManager.stop`) and verify the emulator PID exits cleanly with zero orphan processes.

## Code review

- Run Codex review (`codex exec review -m gpt-6.2-sol -c sandbox_mode=read-only --base main` or Mode B prompted review) on the full branch diff.
- Empirically verify every finding, fix confirmed issues, re-run tests, and run a follow-up review round if substantive changes were made.
- Update `handoff.md` and log commits via `taskflow-cli log commit`.
