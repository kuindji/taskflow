# Handoff: native mobile app (TSK-11 Stage 3)

This is the only state carried between sessions, so keep it short. Each session updates:

- its status row
- the facts the next section needs
- **Next step**

Index: `index.md`. Spec: `docs/superpowers/specs/2026-12-16-native-mobile-app-design.md`. Chain protocol: `chain.md`. TaskTray: `TSK-11`. Stage 1–2 history: `../2026-12-11-mobile-companion/handoff.md`; read it only for a fact this file points to.

## Next step

**Owner, then Section 3 finish (Opus).** Section 3 stopped at its gate for one reason: the iPhone 15 Pro stayed locked all session, so `devicectl` couldn't install (`CoreDeviceError 10003, the device is currently locked`). Everything else passed on the simulator (see Section 3 facts).

1. **Owner:** unlock the iPhone 15 Pro, keep it unlocked and on the same Wi-Fi as the Mac for ~30 min, and relaunch this step.
2. **Section 3 finish** (same worktree, Opus), only the iPhone checks:
   - Debug: start Metro (`cd packages/mobile && APP_VARIANT=development bunx expo start --dev-client --port 8081`), then `bun scripts/install-device.ts --udid 00008130-001E1D611ABA001C --configuration Debug`. Open `com.kuindji.taskflow.mobile` with `agent-device`; GateScreen must show all five checks green. Screenshot.
   - Release probe: `EXPO_PUBLIC_PROBE=1 bun scripts/install-device.ts --udid 00008130-001E1D611ABA001C --configuration Release`. Open, tap "Stream 10 s" three times, and record the dropped-frame counts and whether streaming looks smooth. Pass: no visible stutter, at most 5 dropped frames per 10 s. If it passes, record the fork as the renderer; if not, try candidates 2 and 3 (`03-expo-scaffold.md` Task 5).
   - Both device builds were lost from `ios/build` during the session (a later prebuild wiped `ios/`), so each needs a full build (~10 min). Then update this file and chain to Section 4 as `chain.md` says.

## Status

| # | Step | Status | Commits |
|---|---|---|---|
| – | Brainstorm, spec, previews | done (owner approved 2026-12-16) | 9d377a9a, 71abe614..eac4827b |
| – | Plan | written | 1c3c0b00 |
| – | Owner approval | done 2026-12-16 | – |
| – | Plan review (`gpt-6.2-sol`) | done: 8 rounds (R1: 3 blockers, 17 majors, 3 minors → R8: 0 blockers, 5 majors, all folded; the R8 fixes are not re-reviewed). Triage in `reviews/plan-round-*-triage.md` | 9ae3a890..aa68c78b |
| 1 | Mobile core, session-ui core, PWA removal | done 2026-12-16; Sol review 7 rounds (R1–R6: 12 P2 + 2 P3 confirmed and fixed, 1 rejected by design; R7 clean). Triage `reviews/s1-triage.md` | c16b14de..52109784 (base 8569cecd) |
| 2 | Backend and desktop protocol changes | done 2026-12-16; Sol review 3 rounds (R1: 3 P2, R2: 2 P2, all confirmed and fixed; R3 clean). Triage `reviews/s2-triage.md` | 71c08f5b..bb684a75 (base 75001315) |
| 3 | Expo scaffold and toolchain gate | **stopped at gate 2026-12-16**: simulator all green, markdown fork passes on the simulator; iPhone checks blocked (phone locked). Sol review 7 rounds (R1–R6: 10 P2 + 9 P3 confirmed and fixed; R7: 2 P3, fixed, not re-reviewed). Triage `reviews/s3-triage.md` | 7525a81a..7f7b5638 (base c58b7c1c) |
| 4 | Connection, pairing, saved machines | – | – |
| 5 | Sidebar and layout | – | – |
| 6 | Sessions | – | – |
| 7 | Alerts, release, on-device checks (owner gate) | – | – |

## Section 1 facts (for Sections 2–7)

- **`@taskflow/mobile-core` exports** (`packages/mobile-core/src/index.ts`): `MobileTarget`, `FetchLike` / `FetchInitLike` / `FetchResponseLike` (minimal structural fetch types, so `expo/fetch` fits), `LifecycleSignal`, `LifecycleSource`, `MobileClient`, `MobileClientOptions`, `MobileConnectionStatus`, `MobileWebSocketLike`, `HANDSHAKE_TIMEOUT_MS`, `buildMobileWsUrl`, `useMobileStore`, `MobileStoreState`, `launchSdkSession`, `newLaunchId`, `forgetExitedSdkSession`, `mobileBackendId`, the agent-option label maps + `capitalizeLabel` + `CLAUDE_MODEL_OPTIONS` + `buildComposerConfigOptions` + `fetchAgentModels` + `getInstalledSdkAgents`, `exchangeMobilePairCode`, `parseMachineAddress`, `parsePairingLink`, `AddressOptions`, `PairExchangeResult`, `checkMobileProtocol`, `MobileProtocolVerdict`, `createTaskLaunchFlow`, `TaskLaunchFlow`, `TaskLaunchFlowState`, `TaskLaunchInput`.
- **`normalizePairCode`, `formatPairingLink`, `PAIR_CODE_ALPHABET`** live in `@taskflow/shared` (`utils/pairing.ts`), not mobile-core (Section 4's list says Section 1; import them from shared).
- **Renames:** `MOBILE_BACKEND_ID` → `mobileBackendId(machineId)`; `forgetExitedSdkSession(event, backendId)`; `MobileClient.disconnect()` → `close()`, `subscribeStatus()` → `onStatusChange()`, the `status` getter → `getStatus()`; token storage methods are gone (the token comes from `target`). `exchangeMobilePairCode(origin, code, deviceName, fetch)` sends the code trimmed only (the backend normalises, Section 2).
- **`MobileClient` behaviour beyond the plan (from review):** every redial (`network-changed`, `foreground-long` on an unopened socket, `retry()`, a short wake while `connecting`/`reconnecting`) stops the reconnect policy and dials under a fresh one, so backoff restarts. `retry()` also replaces an open socket. `foreground-probe` on an open socket resets the backoff and sends one heartbeat. `sendRequest` works on an open socket while `connected` **or** `reconnecting` (the long-wake probe), and rejects with "connection lost" when the socket is retired. `onReconnect` fires only on an open after an earlier open; Section 4 must drive the first load from the open (status), not from `onReconnect`.
- **Task launch flow:** `worktree-failed` carries an optional `actionError` when switching to the main checkout fails. `start()` works from `idle` or `create-failed`; other actions are ignored outside their phase. `TaskCreatePayload.createId?` is added in shared; the backend ignores it until Section 2 Task 3c.
- **session-ui:** `githubHeadingSlug` moved to `markdown/headingSlug.ts` (DOM-free; `markdownFragments.ts` uses the DOM). `SdkToolItem` now lives in `timeline/segments.ts` (re-exported from `SdkToolCallCard.tsx`).
- **PWA removed:** `MobileAccessStatus.url` and `TailscaleAuthority.url` are gone; Settings → Mobile Access shows and copies `status.origin` ("Copy address"). `MobilePairCreateResponse.url` is unchanged (still `/mobile/pair#code=`; Section 2 Task 2 replaces it). `mobile-core` typechecks with `tsc --noEmit` and no DOM lib.

## Section 2 facts (for Sections 3–7)

- **`MobilePairCreateResponse`** is `{ code: string; url: string; expiresAt: string }`. `code` is 8 Crockford characters (no dash); `url` is `taskflow://pair?host=<encoded origin>&code=<code>`. The exchange accepts the code in any case, with spaces or dashes (`POST /api/mobile/pair/exchange { code, deviceName }`).
- **Token life:** `MobileAuthService.verifyBearerToken` and the new `touchSession(id)` slide `expiresAt` to now + 90 d. `isSessionActive` is read-only (broadcast filtering must not renew a pairing). Only the mobile WS request guard calls `touchSession` (`index.ts`). **Owner question:** a sliding token with no absolute cap lives forever while used; add a cap from `createdAt` if wanted (spec change).
- **CLI status for mobile:** `sessionLifecycle.getCliStatuses()` (live task/project-owned PTY sessions with a non-idle tracker status) is merged into `SDK_PENDING_REQUESTS_LIST.statuses` for a mobile caller (no separate handler dependency). `SESSION_STATUS` for CLI sessions reaches mobile as `{ sessionId, status, mode: "cli", source?: "activity" }`: `source: "activity"` marks tracker-derived status (output → `working`, inactivity timeout → `attention`, publication and move catch-ups), sent with the new broadcast option `{ audience: "mobile" }`. Hook-driven status (`POST /api/sessions/:id/status`) has no `source` and goes to everyone. `SESSION_EXITED` reaches mobile for CLI sessions. Visibility is not eligibility: mobile still can't resume, close or prompt a CLI session.
- **Pending kind:** `SdkPendingAttentionKind`, `pendingKindOf`, `summarizePendingKind` in `@taskflow/shared`. `SDK_PENDING_REQUESTS_CHANGED` carries `kind?`, and `openedKind?`/`openedRequestId?` only when a request just opened; `SDK_PENDING_REQUESTS_LIST` carries `kinds?`.
- **Task creation:** `TASK_CREATE` with `createId` is idempotent per pairing (`launchScope` + id, 10 min). A replay answers with the task as stored now (instance-filtered), or throws "The task from this request is no longer active" if it was archived or deleted. `launchScope` and `assertLaunchKey` now live in `services/launch-dedupe.ts`.
- **Allowlist:** mobile loses `GIT_STAGE/UNSTAGE/COMMIT/PUSH/DIFF_FILE/DIFF_FILE_CONTENT`; gains `THEMES_LIST` (`GIT_STATUS` stays).
- **`SYSTEM_INFO.mobileProtocol`** is `{ current, minSupported }` from `MOBILE_PROTOCOL_VERSION`/`MOBILE_PROTOCOL_MIN_SUPPORTED`.
- **Deviations from the plan:** Tasks 1 and 2 are one commit (same file). The CLI-status tests live in `ws/auth.mobile.test.ts` (new `describe`), not `tests/session-mobile-cli-status.test.ts`, because the real-server harness is inline there; its `FakePtyManager` gained `emit`. The policy test is `ws/mobile-policy.test.ts`. `TrayStateTracker.onStatusChange(listener)` reports only activity-derived transitions (explicit `set*` callers broadcast themselves). Known flaky and unrelated: `watchRecursive > collapses an oversized flush` fails under the full-suite load, passes alone.

## Section 3 facts (for Sections 4–7)

- **Toolchain gate passed on the simulator with no workarounds.** Expo SDK 58.0.26, RN 0.88.2, React 19.3.0 build under bun's isolated linker as is: no hoisting, no `.npmrc`, no per-package fixes. The desktop keeps React 19.2.4 (`@taskflow/ui/react`, `@taskflow/session-ui/react` in `bun.lock`).
- **One React copy:** `metro.config.js` resolves `react`, `react-native` and `zustand` (and their subpaths) as if `packages/mobile/index.ts` imported them. A Release `expo export` source map has one root each. `unstable_enablePackageExports` is on.
- **GateScreen** (simulator, iPhone 17 Pro, iOS 27): shared import, protocol check, session-ui store hook, JetBrains Mono (`getLoadedFonts()`) and the native WebSocket module are all green. Loopback pairing works: `scripts/dev-pair.ts` → paste the link → `MobileClient` over `createNativeWebSocket` → `SYSTEM_INFO` with `mobileProtocol {"current":1,"minSupported":1}`. GateScreen and the probe are lazy imports; a Release export holds neither.
- **Native modules:** `modules/taskflow-websocket` (module name `TaskflowWebSocket`; events `open`/`message`/`error`/`close` with `id`) and `modules/taskflow-background-grace` (app delegate subscriber only), autolinked from `modules/`. JS side: `src/lib/websocket-events.ts` (`NativeSocketRouter`, tested) and `src/native/websocket.ts` (`createNativeWebSocket`, `isNativeWebSocketAvailable`; falls back to RN `WebSocket` through an adapter).
- **Theme:** `buildMobileTheme(source)` in `src/lib/theme-build.ts`. `mobileThemeById(id)` is in `src/theme/theme.ts`. `ThemeProvider` and `FONT_CODE` are in `src/theme/ThemeProvider.tsx`; **`useTheme` and `ThemeContext` are in `src/theme/useTheme.ts`** (react-refresh lint). Floors beyond the plan: primary/accent/destructive labels get 4.5:1 on their fills. Translucent tokens composite over their own surface. Tints: warning 14%, info 12%, destructive 14% over the background. `parseCssColor` reads CSS numbers (signs, leading dots, exponents, percentages, clamped) and multiline `rgb()`.
- **ATS:** `NSAllowsLocalNetworking` is `APP_VARIANT === "development"` and is always written (prebuild merges into an existing Info.plist). `ios:sim` prebuilds with the development variant; `install-device.ts` defaults to development for Debug and production for Release.
- **`install-device.ts`** builds for `id=<udid>` with `-allowProvisioningDeviceRegistration`; `--generic` builds for `generic/platform=iOS`, which works while the phone is locked (only the install needs it unlocked). The DerivedData is `packages/mobile/ios/build`.
- **`dev-pair.ts`:** start the sandbox backend with `TASKFLOW_CONFIG_DIR=<scratch> TASKFLOW_DEV=1 TASKFLOW_DEV_PORT=<port> TASKFLOW_PORT_FILE=<scratch>/port.txt bun packages/backend/src/index.ts`. The script authenticates with the subprotocols `["taskflow", "taskflow.auth.<token>"]`, because the app tsconfig's DOM lib has no Bun `headers` option. Every step has a 15 s deadline.
- **Markdown spike (simulator only so far):** the t3code fork (`deps/react-native-enriched-markdown-1.2.0-t3.21-cc403e25.tgz`; package.json `"enriched-markdown": { enableMath: false, enableCodeHighlight: false, enableVideo: false }`; its postinstall stays blocked, which is fine with those off) installs, builds and renders headings, lists, inline code, links, blockquotes and tables in theme colours. The table needs `rowEvenBackgroundColor`/`rowOddBackgroundColor`, or its rows are white. `renderers.code` hands fenced blocks to our component (stub on `warningTint`); keep `renderers` referentially stable. Long press gives Copy / Copy as Markdown. Simulator Debug stream: 0 dropped frames per 10 s. **Still needed: the iPhone Release measurement**, then record the choice here.
- **Metro gotcha:** `CI=1 expo start` disables file watching; run Metro without `CI` (stdin from `/dev/null`). `EXPO_PUBLIC_*` is read when Metro starts, so restart it to toggle the probe.
- **Deviations:** Tasks 1, 2 and 4 landed in one commit (`c26141d9`), because GateScreen needs the theme and the socket. The theme hook file split is described above. `expo` warns that 58.1.3 is available; it is pinned to `~58.0.26` as planned.
- **Cleanup done:** the simulator was deleted with its DerivedData, the sandbox backend and Metro were stopped, and the `.worktrees/@kuindji` symlink was removed.

## Owner decisions (2026-12-16)

- **Connection:** Tailscale + one-time pairing, token in the Keychain. Desktop → desktop stays on the SSH tunnel.
- **Scope:** sidebar and sessions only, with git state but no git actions.
  - Not included: files, diffs, read-aloud, PRs, browser, workflows, usage, sharing, cloud, push notifications.
  - The terminal view can wait.
- **Machines:** one machine at a time. Every machine is paired from its own Settings screen.
- **Build:** a new Expo app over Taskflow's client logic.
- **Look:** closer to desktop Taskflow. Approved preview: `previews/claude/` v2, at `c5dd3e9d`.
  - Tasks are the unit, and agent pills are the attention signal.
  - The iPhone expands one task at a time.
  - The iPad shows the workspace header and tab bar.
  - Projects are workspaces.
  - No subtasks.
  - Task titles align with the project name.

## Facts for the next step

- **Worktree `bun install`:** it needs a temporary `.worktrees/@kuindji` symlink (pen-icons `file:` path). Afterwards, remove the symlink and keep the pen-icons entry in `node_modules/.bun`. See the old handoff's "Worktree pen-icons quirk".
- **Tests:** run UI tests from the repo root, one file at a time (`mock.module` leaks between files).
- **Dev backend sandbox:** use real `HOME` plus `TASKFLOW_CONFIG_DIR=<scratch>` plus `TASKFLOW_DEV=1 TASKFLOW_DEV_PORT=<port>`, so agent CLIs stay logged in. Seed over the WS API.
- **t3code clone** at the pinned commit `8f52da1d`: re-clone it into the session scratchpad when a section needs it (`git clone https://github.com/pingdotgg/t3code` then `git checkout 8f52da1d59d9f786251ff0bb2812e632a41fcfde`).
- **PWA sources:** they disappear in Section 1 Task 6. Read them afterwards with `git show eac4827b:packages/mobile/src/...`.
