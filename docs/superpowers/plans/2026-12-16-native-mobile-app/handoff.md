# Handoff: native mobile app (TSK-11 Stage 3)

This is the only state carried between sessions, so keep it short. Each session updates:

- its status row
- the facts the next section needs
- **Next step**

Index: `index.md`. Spec: `docs/superpowers/specs/2026-12-16-native-mobile-app-design.md`. Chain protocol: `chain.md`. TaskTray: `TSK-11`. Stage 1–2 history: `../2026-12-11-mobile-companion/handoff.md`; read it only for a fact this file points to.

## Next step

**Section 2: Backend and desktop protocol changes** (`02-backend-desktop.md`). Implementer: Sonnet.

The plan was approved by the owner on 2026-12-16 ("Good. You can start implementing."), including the decisions in `index.md` → Decisions. Chained sessions; implementers per `chain.md`.

## Status

| # | Step | Status | Commits |
|---|---|---|---|
| – | Brainstorm, spec, previews | done (owner approved 2026-12-16) | 9d377a9a, 71abe614..eac4827b |
| – | Plan | written | 1c3c0b00 |
| – | Owner approval | done 2026-12-16 | – |
| – | Plan review (`gpt-6.2-sol`) | done: 8 rounds (R1: 3 blockers, 17 majors, 3 minors → R8: 0 blockers, 5 majors, all folded; the R8 fixes are not re-reviewed). Triage in `reviews/plan-round-*-triage.md` | 9ae3a890..aa68c78b |
| 1 | Mobile core, session-ui core, PWA removal | done 2026-12-16; Sol review 7 rounds (R1–R6: 12 P2 + 2 P3 confirmed and fixed, 1 rejected by design; R7 clean). Triage `reviews/s1-triage.md` | c16b14de..52109784 (base 8569cecd) |
| 2 | Backend and desktop protocol changes | – | – |
| 3 | Expo scaffold and toolchain gate | – | – |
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
