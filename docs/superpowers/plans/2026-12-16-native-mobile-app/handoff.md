# Handoff: native mobile app (TSK-11 Stage 3)

This is the only state carried between sessions, so keep it short. Each session updates:

- its status row
- the facts the next section needs
- **Next step**

Index: `index.md`. Spec: `docs/superpowers/specs/2026-12-16-native-mobile-app-design.md`. Chain protocol: `chain.md`. TaskTray: `TSK-11`. Stage 1–2 history: `../2026-12-11-mobile-companion/handoff.md`; read it only for a fact this file points to.

## Next step

**Owner gate (Stage 3 complete), now on TestFlight.** Sandboxes A and B are torn down and the dev app is uninstalled from both devices. The app ships through TestFlight as `com.bearingkind.taskflow` (see "TestFlight"). The owner expects follow-ups and design changes; the desktop needs this branch's backend before the TestFlight app can pair with it, and the owner said not to merge yet. Nothing is pushed.

## Status

| # | Step | Status | Commits |
|---|---|---|---|
| – | Brainstorm, spec, previews | done (owner approved 2026-12-16) | 9d377a9a, 71abe614..eac4827b |
| – | Plan | written | 1c3c0b00 |
| – | Owner approval | done 2026-12-16 | – |
| – | Plan review (`gpt-6.2-sol`) | done: 8 rounds (R1: 3 blockers, 17 majors, 3 minors → R8: 0 blockers, 5 majors, all folded; the R8 fixes are not re-reviewed). Triage in `reviews/plan-round-*-triage.md` | 9ae3a890..aa68c78b |
| 1 | Mobile core, session-ui core, PWA removal | done 2026-12-16; Sol review 7 rounds (R1–R6: 12 P2 + 2 P3 confirmed and fixed, 1 rejected by design; R7 clean). Triage `reviews/s1-triage.md` | c16b14de..52109784 (base 8569cecd) |
| 2 | Backend and desktop protocol changes | done 2026-12-16; Sol review 3 rounds (R1: 3 P2, R2: 2 P2, all confirmed and fixed; R3 clean). Triage `reviews/s2-triage.md` | 71c08f5b..bb684a75 (base 75001315) |
| 3 | Expo scaffold and toolchain gate | done 2026-12-17: simulator and iPhone 15 Pro all green; markdown renderer is the t3code fork (iPhone Release: 0 dropped frames ×3). Sol review 7 rounds (R1–R6: 10 P2 + 9 P3 confirmed and fixed; R7: 2 P3, fixed, not re-reviewed). Triage `reviews/s3-triage.md` | 7525a81a..7f7b5638 (base c58b7c1c) |
| 4 | Connection, pairing, saved machines | done 2026-12-17: all six simulator checks green (screenshots `reviews/s4/`). Sol review 8 rounds (R1–R7: 21 P2 + 5 P3 confirmed and fixed; R8: 2 P2 + 1 P3, fixed, not re-reviewed). Triage `reviews/s4-triage.md` | 7a276bab..16ecb0e3 (base a1bd709c) |
| 5 | Sidebar and layout | done 2026-12-17: iPhone and iPad simulator checks green (screenshots `reviews/s5/`). Sol review 8 rounds (R1–R7: 18 P2 + 15 P3 confirmed and fixed; R8: 2 P2 + 1 P3, fixed, not re-reviewed). Triage `reviews/s5-triage.md` | 26f3a1bb..3ee8a1ff (base 5dc7ea22) |
| 6 | Sessions | done 2026-12-17: iPhone, iPad and desktop-continuity simulator checks green (screenshots `reviews/s6/`). Sol review 8 rounds (R1–R7: 30 P2 + 6 P3 confirmed and fixed, 1 P2 rejected; R8: 3 P2, 2 fixed, 1 deferred; the R8 fixes are not re-reviewed). Triage `reviews/s6-triage.md` | 18bfd353..3332e313 (base 4f552e4e) |
| 7 | Alerts, release, on-device checks (owner gate) | done 2026-12-17, waiting on the owner: device checks 1 and 3–7 green on the iPhone and iPad (screenshots `reviews/s7/`), check 2's Wi-Fi toggle and the two camera checks left to the owner. Sol review 8 rounds (R1–R7: 26 P2 + 9 P3 confirmed and fixed, 2 deferred; R8: 1 P2 + 1 P3, fixed, not re-reviewed). Triage `reviews/s7-triage.md`. Final review of Stage 3 (base 8569cecd), 4 rounds (`reviews/final-triage.md`): 7 P2 + 4 P3 fixed; the `createId` restart dedupe (P2), the Force stop resync gap (P2, Section 6's) and a New Task draft rejection (P3) deferred. R4's fixes are not re-reviewed | 0e9629c5..bd7e2e1f (base 733df759) |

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
- **Markdown spike:** the t3code fork (`deps/react-native-enriched-markdown-1.2.0-t3.21-cc403e25.tgz`; package.json `"enriched-markdown": { enableMath: false, enableCodeHighlight: false, enableVideo: false }`; its postinstall stays blocked, which is fine with those off) installs, builds and renders headings, lists, inline code, links, blockquotes and tables in theme colours. The table needs `rowEvenBackgroundColor`/`rowOddBackgroundColor`, or its rows are white. `renderers.code` hands fenced blocks to our component (stub on `warningTint`); keep `renderers` referentially stable. Long press gives Copy / Copy as Markdown. Simulator Debug stream: 0 dropped frames per 10 s. **Choice: the t3code fork** (candidate 1). iPhone 15 Pro, Release, `EXPO_PUBLIC_PROBE=1`, 2026-12-17: 0, 0 and 0 dropped frames over three 10 s streams, no visible stutter in mid-stream screenshots. The counter measures JS-thread frames only.
- **iPhone 15 Pro, 2026-12-17:** the Debug dev client (Metro over the LAN at `192.168.10.200:8081`) shows all five GateScreen checks green. On first launch the dev launcher asks for local-network access ("Finding Dev Servers" → Done), then lists the Metro server, and the dev menu shows once (Continue). The phone now has the Release probe build installed (same bundle id). `ios/build` was deleted afterwards (1.6 GB); each device build takes about 5–7 min from scratch.
- **Metro gotcha:** `CI=1 expo start` disables file watching; run Metro without `CI` (stdin from `/dev/null`). `EXPO_PUBLIC_*` is read when Metro starts, so restart it to toggle the probe.
- **Deviations:** Tasks 1, 2 and 4 landed in one commit (`c26141d9`), because GateScreen needs the theme and the socket. The theme hook file split is described above. `expo` warns that 58.1.3 is available; it is pinned to `~58.0.26` as planned.
- **Cleanup done:** the simulator was deleted with its DerivedData, the sandbox backend and Metro were stopped, and the `.worktrees/@kuindji` symlink was removed.

## Section 4 facts (for Sections 5–7)

- **`useConnection()`** (`src/connection/useConnection.ts`) returns `{ state, controller, machines, backendId, transport, refreshArchived, resetKey }`. Use `transport` (gated) and `backendId` for every feature request and for `useSdkSessionStore`; never the raw client. `transport`/`backendId` are null between a reset and the next attach.
- **`ConnectionState`** (`src/lib/connection-controller.ts`), beyond the plan (review):
  - a first state `{ kind: "starting" }` while the Keychain is read (Home renders a blank screen, so the pair screen doesn't flash);
  - `unreachable` carries `retrying: boolean`: "Try again" keeps the state `unreachable` with `retrying: true` until the handshake passes; `UnreachableNotice` takes `retrying`;
  - only a passed protocol check on the current socket publishes `connected`; the unreachable timer runs until then.
- **Controller API changes:** the client type is `ConnectionClient` (a `Pick` of `MobileClient`), so tests use fakes. `remove()` resolves `"removed" | "removed-not-signed-out" | "save-failed"` (Machines shows an alert for the last two). `pair()` reads the list before spending the code and waits for the Keychain write. `getMachines()` and `dispose()` were added; `init()` after `dispose()` reconnects. Replaced, cancelled or unsaved pairing tokens are signed out best effort.
- **mobile-core change:** `MobileClient.logout()` now resolves `boolean` (true when the machine confirmed: 2xx or 401).
- **Wiring** lives in plain TS: `src/connection/app-connection.ts` (`createAppConnection`), rendered by `ConnectionProvider` through `useSyncExternalStore` (oxlint forbids reading refs during render). The provider also supplies the machine's theme (`ThemeProvider`); the theme id survives a switch until the next machine's settings load.
- **Archived refresh:** "a workspace is open" is approximated as "`refreshArchived()` was called since the last reset"; gated reconnects reload archived tasks then. Section 5 may make this precise.
- **Navigation:** `src/navigation/RootNavigator.tsx`, one native stack `Home | Machines | Pair` with `headerShown: false`; `NavigationContainer` is keyed on `resetKey` (`App.tsx`). `HomeRoute` switches on the state: `no-machines` → `PairScreen`, `revoked` → `RevokedScreen`, `incompatible` → `IncompatibleScreen`, else **`src/screens/HomeScreen.tsx`, a placeholder** (machine head + project names + `UnreachableNotice`) that Section 5 replaces with the sidebar; keep its machine head behaviour (title opens Machines).
- **Pairing links:** `src/navigation/pending-pair-link.ts` keeps an unconfirmed link across a navigator reset and remembers paired links; `PairRoute` clears it on `beforeRemove`. A link never pairs without a tap.
- **UI primitives** for later sections: `src/ui/Button.tsx` (`Button` default/primary/danger/ghost, `TextButton`), `src/ui/Field.tsx`, `src/ui/NavBar.tsx`, `src/ui/type.ts` (`TYPE` sizes from the preview), `src/connection/CenterState.tsx`.
- **Removed:** `src/dev/GateScreen.tsx` and `LoopbackPairCheck.tsx` (superseded by the real pairing flow). `MarkdownProbe` stays behind `EXPO_PUBLIC_PROBE=1` with a plain `ThemeProvider`.
- **Deviations:** Machines shows "Paired <date>" (no last-connected time is stored); a re-pair keeps a renamed label; a new pairing takes `SYSTEM_INFO.hostname` as its label (`IKMax.local` for both local sandboxes). `UNREACHABLE_AFTER_MS` unchanged (8 s).
- **Simulator run, 2026-12-17** (on the code after review R1; later fixes were checked by unit tests, plus re-pair and the "Trying…" notice by hand): sandboxes A on port 47811 (2 projects) and B on 47812 (1 project), `TASKFLOW_CONFIG_DIR=<scratch>`; redirect pair 18890 → 18891. Checks 1–6 all passed. Restarting a stopped backend reconnected in ~20 s (backoff) with no tap. Simulator, sandboxes, Metro and DerivedData were removed afterwards.
- **Simulator gotchas:** `pod install` needs `LANG=en_US.UTF-8` (Ruby 4 encoding error otherwise). The Expo dev-menu bubble sits over the top-right corner (Machines/Edit): drag it away with `agent-device gesture pan 366 75 0 685 600`. agent-device `press … --settle` sometimes doesn't dispatch; a plain `press` does. A deep link from `agent-device open <id> <url>` may raise iOS's "Open in Taskflow?" alert the first time.

## Section 5 facts (for Sections 6–7)

- **`@legendapp/list` v3.9.4** has no root `"."` export — import `LegendList` and `LegendListRef` from `@legendapp/list/react-native`.
- **`mobile-core` & shared additions:** `useMobileStore` adds `changeStats` (`GIT_CHANGE_STATS`) and `pendingKindBySession` (`SDK_PENDING_REQUESTS_CHANGED` / `SDK_PENDING_REQUESTS_LIST.kinds`), pruning task stats on disabled/failed worktrees and reconciling `archivedTasks` on `TASK_LIST`. `createTaskLaunchFlow` adds `{ phase: "task-unavailable", error }`, pauses in `main-checkout-ready` when a requested worktree is disabled externally, and reconciles lost `TASK_DISABLE_FAILED_WORKTREE` replies via `TASK_LIST`. `@taskflow/shared` now exports `FailedWorktreeRecovery` from `utils/worktree-state.ts`.
- **Polyfill:** `packages/mobile/src/native/polyfills.ts` (imported first in `index.ts`) fills `globalThis.crypto.randomUUID` from `expo-crypto` (`~58.0.9`).
- **Pure modules (`packages/mobile/src/lib/`):** `sidebar-model.ts` (`buildSidebar`, `buildArchivedList`, `getSelectableProjects`, `sessionRowLabel`, `workspaceAccessibilityLabel`, `projectAccessibilityLabel`, `tabAccessibilityLabel`, `PROJECT_WORKSPACE_PREFIX`), `workspace-selection.ts` (`INITIAL_WORKSPACE_SELECTION`, `reduceSelection`, `activeTabFor`, `defaultProjectIdForSelection`), `layout.ts` (`REGULAR_WIDTH_MIN = 700`, `isRegularWidth`).
- **Navigation & Section 6 plug-in points:** `RootNavigator` stack is `Home | Session | Machines | Pair | Archived` (`src/navigation/types.ts`). `HomeSplit` (`src/navigation/HomeSplit.tsx`) keeps `SidebarScreen` mounted across compact ↔ split (`360 pt` sidebar) so scroll position and selection survive resize/rotation. `SessionRoute` (`RootNavigator.tsx`) and `WorkspacePane` (`src/workspace/WorkspacePane.tsx`) render `SessionPlaceholder` (CLI sessions already show `"Running in a terminal on <machine>"`). `HomeSplit.handleNewSession` shows a stub Alert until Section 6 replaces it with `NewSessionSheet`.
- **`useConnection()`** now exposes `refreshArchived(): Promise<boolean>` (shared deduplicated `archiveLoader`, used by `ArchivedScreen` and `HomeSplit`) and `setTaskWorkspaceOpen(open: boolean)` (synced from `HomeSplit` so reconnects reload archived tasks only while a task workspace is visible).
- **Seed script & simulator checks (2026-12-17):** sandbox on port `47821`, Metro on `8081`. `packages/mobile/scripts/dev-seed.ts --port-file <file> --repos-dir <dir> [--theme <id>]` preflights both repo paths (`taskflow-demo`, `mailtray-demo`), seeds 5 active tasks (pinned + 2 shell sessions, worktree, no-worktree + hidden subtask, plain, failed worktree via `.worktrees` blocker when modern git allows unborn HEAD), a project shell session, and 1 archived task; `--theme <id>` switches the desktop theme via `SETTINGS_UPDATE`. Verified on `TF iPhone` (iOS 27) and `TF iPad 12.9` (iOS 27) via `agent-device` (screenshots in `reviews/s5/`: Catppuccin Mocha, Gruvbox Dark, Nordic, expanded task/project, failed-worktree recovery, NewTaskSheet, iPad split + tab switch); simulators, sandbox, Metro, and `ios/build` DerivedData removed afterwards. **Simulator build note:** do not pass `CODE_SIGNING_ALLOWED=NO` to `xcodebuild` for simulator builds, or `expo-secure-store` Keychain calls fail with `-34018`.
- **Deviations from preview/plan:** `ProjectRow` uses a non-overlapping 44×44 pt chevron column and `TaskCard` aligns titles and the pinned separator at 44 pt (vs 32 pt in the HTML preview) so iOS taps near the chevron cannot fall through to the adjacent workspace button. `ExpandedWorkspace` says `<n> behind upstream` instead of `<n> behind main` because `ChangeStats.behind` reflects `branch.ab` against the branch's upstream. Icons (`src/ui/Icons.tsx`) are pure RN Views (no extra SVG native dependency).

## Section 6 facts (for Section 7)

- **Plug-in points for alerts:** `openSession(navigation, sessionId, requestId?)` (`navigation/open-session.ts`) resets the stack to `[Home, Session]` (or only focuses a request when the top route already shows the session); `Session` route params are `{ sessionId, requestId? }`. `requestToFocus` and `sessionOpenAction` are in `lib/session-nav.ts`; `ChatFeed` scrolls to a pending request once (`rowIndexForRequest` also matches a plan row's linked approval). On the iPad, `HomeSplit.handleTaskOpened` / `onSelectTab` select a task and tab. `findSessionContext(projects, tasks, sessionId)` (`lib/session-lookup.ts`) gives `{ ref, workspaceId, workspaceTitle, owner }`.
- **Session screen:** `SessionScreen` (`src/session/`) routes by `resolveSessionView` to chat, transcript (interrupted, Resume/Close), starting, CLI card or gone; one subscription per session key through `sessionHolds` (`session/hold.ts`). The iPad pane remounts it on a tab switch, so row and composer state lives in `session/session-ui-store.ts` (zustand, keyed by session key): question drafts, denial reasons, open work groups, in-flight send and request replies, composer error, Interrupt / Force stop progress, and the `synced` flag. It is cleared on a machine switch. Add new per-session UI state there, not in components.
- **Pure modules (`src/lib/`):** `session-view`, `feed-rows`, `composer-state`, `subscription-plan`, `request-submit`, `command-output`, `ansi`, `highlight`, `hold-registry`, `launch-retry`, `session-nav`, `session-lookup`, `session-ui-state`, `approval-detail`, `keyboard-overlap`. `session-ui` gained `requests/user-input-answers`, `timeline/turn-key` and core exports (`matchPlanApprovalsToItems`, `isSessionRunning`, `sessionTurnKey`, the user-input helpers).
- **Dependencies added:** `prismjs` (+ `@types/prismjs`) and `expo-clipboard` (`~58.0.4`).
- **Deviations:**
  - The `starting` view needs the session to be actually coming up (`status === "initializing"`, no items, store loading or snapshot `initializing`). A fresh SDK session reports `initializing` globally until its first turn, so the plan's rule left it on "Starting" forever. A failed first subscribe shows the chat with its error and "Try again".
  - Remote markdown images are blocked (`resolveImageSource` returns an empty source: placeholder, no request) so opening a chat never contacts a third party. There is no tap-to-load.
  - The CLI card shows live activity (working, idle, your turn, needs approval), not the sidebar's "terminal" tag.
  - Keyboard avoidance is a measured `KeyboardAvoider` (window coordinates), not `KeyboardAvoidingView`: that needs a vertical offset under the nav bar and misreads the iPad pane.
  - Approval details clamp to 4 lines only when `detailMayClip` is true (and then "Show more" is offered), so nothing is hidden before a grant.
  - `useSocketStatus` (`connection/`) is shared by the sidebar and the session banner.
- **Not rendered yet:** work-log rows show one-line previews for file diffs, file reads, searches and tool JSON; only commands expand to their output.
- **Known gaps (deferred, all rare):**
  - A Kimi plan review arrives as a `user_input` question with no plan reference, so a truncated plan can't gate it (the desktop card is the same).
  - The interrupt request names no turn, so a resync the app can't see (a server-triggered one with no reconnect) can leave Force stop aimed at a newer turn. The real fix is the backend taking an expected turn id.
  - A retried launch whose first reply was lost can select its tab before the pill exists, and a sidebar update in between can drop the selection (`HomeSplit.handleSessionCreated` has no pending-launch target).
  - The 10 s Force stop state was not seen live on the simulator (Claude stopped at once); it is covered by `composer-state` tests. The soft keyboard wasn't exercised (the simulator uses the hardware keyboard), so `KeyboardAvoider` is unit-tested only: check it on the iPhone in Section 7.
- **Simulator notes (2026-12-17):** same sandbox recipe as Section 5 (port `47821`, Metro `8081`, `dev-seed.ts`, `dev-pair.ts` link opened with `xcrun simctl openurl`; the simulator keeps its Keychain pairing across installs, so a revoked screen means pair again). Desktop continuity was checked with Vite on 5199 (`TASKFLOW_UI_ORIGINS=http://localhost:5199`): a prompt typed on the desktop appears on the phone and the reverse. `agent-device`: coordinate `press x y` sometimes didn't register; `snapshot -i` then `press @ref` was reliable, and `fill` fails if the target moved. Simulators, sandbox, Metro, Vite, Playwright and `ios/build` were removed afterwards.
- **Backend quirk:** `refreshTasks` (mobile-core) refreshes tasks only, not projects; project sessions rely on `PROJECT_UPDATED` events.

## Section 7 facts (owner gate)

- **Alerts:** `src/lib/alert-detector.ts` (pure, 44 tests) and `src/alerts/AlertProvider.tsx` / `AlertBanner.tsx`.
  - The detector sees each live event before the store applies it, through `EventTap` (`connection/app-connection.ts`).
  - Its `reconnected()` runs from the raw client's `onReconnect`, at socket open, before the new socket's events. The gated transport's handler fires only after the handshake.
  - CLI sessions alert on hook statuses only. Until a hook is heard, the store saying `working` (snapshot or reload) stands in for a missed turn start.
  - A request for a session no sidebar workspace lists yet waits 10 s (`OWNER_WAIT_MS`) for the reload. A task counts only once its project is loaded.
  - The banner is a `FullWindowOverlay`, so it shows over native sheets. It is not modal for VoiceOver.
  - A tap on the banner:
    - while New Task or New Session is busy: only dismisses it (`workspaceTarget.setSheetBusy`);
    - on the iPhone: opens the session (`openSession`);
    - on the iPad: selects the workspace and tab.
- **Licenses:** `scripts/gen-licenses.ts` → `src/generated/licenses.json` (739 entries).
  - Run it after any dependency change.
  - Native and vendored notices come from `THIRD_PARTY_LICENSES.md` sections ("Native libraries in the iOS app", including LLVM and dtoa inside Hermes).
  - The screen is reachable from Machines and from the unpaired pair screen.
- **Icon:** `assets/icon.png` (1024², opaque), rendered from `electron/build/icon.svg`.
- **Behaviour added by the final review:**
  - `controller.cancelPair()`: leaving Pair cancels a pairing in flight; one already saved is rolled back and its token signed out.
  - `runGate(l, reopened)`: a socket reopened during the first load still runs the reconnect handlers.
  - `SessionRoute` moves its chat into the split pane when the width becomes regular (Split View, rotation).
  - Markdown links open in the browser (http/https only, `lib/web-link.ts`); the renderer opens nothing itself.
  - `useConnection().reloadData()`: the sidebar's retry reloads data and theme together.
  - `SdkSubscribeOptions.resyncOnReconnect` (session-ui; mobile passes `false`): the session hold owns one reconnect resubscribe per session.
  - `cliCardText`: an interrupted CLI session shows "Stopped".
- **Device checks, 2026-12-17.** Sandboxes: A on port 18801 (Tailscale Serve `https://ikmax.tail1f2f21.ts.net:8443`), B on port 18802 (`:8444`). Builds: Release via `ios:device`. The Release build of bd7e2e1f is installed on both devices and connects to A (checked 18:17).
  1. Pair, typed code: iPhone and iPad green. The in-app QR scan is left to the owner.
  2. Reconnect: 30 s in the background, then back: reconnected with no tap, and a fresh RPC worked. **Wi-Fi off/on is left to the owner** (Control Center).
  3. Continuity: a desktop Claude SDK session; prompts from the iPhone, then the iPad, then the desktop all land in one transcript. The soft keyboard kept the composer visible on both devices (the Section 6 `KeyboardAvoider` gap is closed).
  4. Approval:
     - The "waiting for you" and "needs approval" banners showed on the iPhone sidebar.
     - Allow once on the iPhone's card ran the command, and the desktop showed the turn done.
     - The prompt was sent from the desktop, not the iPhone (a deviation).
     - `date` ran without asking (Claude allows read-only commands); `touch` asked.
  5. Theme: Gruvbox Dark on the desktop was followed live by both devices.
  6. Revoke: the iPad showed "IKMax.local removed this iPad"; "Pair again" with a fresh code worked.
  7. Switcher: the iPhone paired with B (`machine-b-demo` only), then switched back to A.
- **Owner checks:**
  1. In the app on either device, Machines → Pair a machine → scan the QR from the dev desktop (Vite on `http://localhost:5199` with A, or A's Settings → Mobile Access).
  2. Open the same `taskflow://pair` QR with the system Camera.
  3. Wi-Fi off/on on the iPhone while a session is open: its feed stays, and no launch repeats.
  4. iPad Split View: open a chat at compact width, then widen past half: the chat moves into the split pane with its tab selected (agent-device can't resize Split View).
- **Teardown: done 2026-12-17** before the owner checks, at the owner's request (owner checks 1–4 now go through the TestFlight build). Steps used:
  - Disable Mobile Access in A and B: `bun <scratch>/tools/ws-req.ts <scratch>/{A,B}/port.txt settings:update '{"mobileAccess":{"enabled":false}}'`.
  - Kill the pids in `<scratch>/A/pid`, `<scratch>/B/pid` and `<scratch>/vite.pid`.
  - Check that `tailscale serve status` shows "No serve config" (that was the state before).
  - Delete the scratch dirs. Scratch: `/private/tmp/claude-501/-Users-kuindji-Projects-taskflow--worktrees-mobile-companion-app-plan/afa9738c-8192-4f8b-8465-480d7ca5bc65/scratchpad`.
- **Follow-ups (deferred):**
  - Connecting after a quiet CLI spell has already set the snapshot to `attention` can miss that turn's completion alert. The backend would need to report hook status separately from the tray tracker's activity status.
  - Two backends enabling Mobile Access at the same moment can race on the Tailscale Serve config. A restart left A in `state:"error"` until it was toggled off and on.
  - Two machines with the same hostname look identical in Machines. Show the address when labels collide.
  - The Claude mode label says "default" where the picker says "Manual".
  - Section 6's known gaps still stand (Kimi plan review, Force stop turn id, retried-launch tab selection). The final review also reproduced the Force stop one through an in-place `SDK_SESSION_RESYNC`.
  - **Owner question:** `TASK_CREATE`'s `createId` dedupe is in memory for 10 min (Section 2). A retry after a backend restart or a longer outage can create a second task. Persist the mapping, or reconcile before offering a retry?
  - A definitive `TASK_CREATE` rejection (project deleted) locks the New Task draft with only a retry; it should show the error and let the owner edit.

## TestFlight

- **Bundle ids:** production `com.bearingkind.taskflow`, development `com.bearingkind.taskflow.dev` (a dev build sits next to the TestFlight install). The old `com.kuindji.taskflow.mobile` builds are uninstalled. Team `9SX8S58CA8`.
- **App Store Connect:** app "BearingKind Taskflow" (id 6848702737; "Taskflow" is taken), SKU `bearingkind-taskflow-ios`. Internal group "Internal" has access to all builds; the owner is its tester. `ITSAppUsesNonExemptEncryption` is false, so builds need no compliance answer.
- **Upload:** `LANG=en_US.UTF-8 bun run --cwd packages/mobile ios:testflight` (prebuild production, archive into `ios/testflight`, export with `destination upload`, then delete `ios/testflight`). Xcode signs and uploads through the Apple account in Xcode; it raises the build number past the latest upload. Missing-dSYM warnings for React, Hermes and ExpoCameraBarcodeScanning are expected.
- **Gotcha:** don't delete `ios/build` between `pod install` and the build: React Native's codegen output lives there.
- **First upload:** 0.1.0, 2026-12-17.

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
