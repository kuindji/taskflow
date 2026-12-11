# Section 6: Tailscale HTTPS, origin-bound mobile auth & principal allowlist, and Settings UI

**Reads first:** `handoff.md`, `../2026-12-11-mobile-companion.md`, spec §4.

**Goal:** Manage serialized, ownership-tracked `tailscale serve` HTTPS proxying (started after ephemeral port bind, with a provisional probe authority and never overwriting unknown targets), implement origin-bound mobile bearer + WS subprotocol auth (`taskflow.mobile.<token>`) avoiding RFC 6265 cross-port cookie leakage, enforce `local` / `mobile` / `sdk-agent` principal allowlists (rejecting mobile `initCommand`/`cwd`/`master`, blocking CDP & desktop admin, owner-scoping broadcasts), add `config.mobileDir` and update typed UI settings fixtures, serve `/mobile/*` with strict CSP, and expose Tailscale status, QR pairing, and revocation in Desktop Settings.

## Task 1: Shared types, `SettingsStore`, `config.mobileDir`, typed UI fixtures, and WS constants

- [ ] `packages/shared/src/types/settings.ts`:
  - Add `MobileAccessSettings`: `{ enabled: boolean; tailscalePort: number }`.
  - Add `mobileAccess: MobileAccessSettings` to `AppSettings` and `mobileAccess?: NullablePartial<MobileAccessSettings>` to `SettingsUpdatePayload`.
- [ ] `packages/backend/src/services/settings-store.ts`:
  - Wire `mobileAccess: { enabled: false, tailscalePort: 443 }` into ALL three explicit paths: `DEFAULTS`, disk read / normalization, and section update (`tailscalePort` integer in `1..65535`, fallback `443`).
- [ ] `packages/backend/src/config.ts`:
  - Add optional `mobileDir: string | undefined` resolved from `process.env.TASKFLOW_MOBILE_DIR` (dev fallback to `join(import.meta.dir, "..", "..", "mobile", "dist")` if present) and `tailscaleOwnershipFile: join(BASE_DIR, `tailscale-serve-${instanceId}.json`)` and `mobileSessionsFile: join(BASE_DIR, `mobile-sessions-${instanceId}.json`)`.
- [ ] Update all typed `AppSettings` fixtures in BOTH `packages/ui` (`packages/ui/src/lib/test-settings.ts`, `packages/ui/src/components/workspace/AgentOptionsPanel.discovery.test.tsx`, `packages/ui/src/components/sidebar/NewTaskDialog.start-with.test.tsx:55`, and any remaining matches from `rg "AppSettings" packages/`) AND `packages/tui` (`packages/tui/src/settings/store.test.ts:6`, `packages/tui/src/opentui/test-helpers.ts:78`) to include `mobileAccess: { enabled: false, tailscalePort: 443 }` so `@taskflow/ui` and `@taskflow/tui` both typecheck cleanly in this section.
- [ ] `packages/shared/src/types/mobile.ts` (new, re-exported from `packages/shared/src/index.ts`):
  - `TailscaleDiagnostic = "not-installed" | "not-running" | "not-logged-in" | "https-disabled" | "permission-denied" | "port-conflict" | "probe-failed" | "unknown"`.
  - `MobileAccessStatus`, `MobilePairCreateResponse`, `MobileDeviceSummary`, `MobileDevicesListResponse`, `MobileDeviceRevokePayload`.
- [ ] `packages/shared/src/constants.ts`: add `MOBILE_STATUS`, `MOBILE_STATUS_CHANGED`, `MOBILE_PAIR_CREATE`, `MOBILE_DEVICES_LIST`, `MOBILE_DEVICE_REVOKE`, `MOBILE_DEVICES_REVOKE_ALL`.

## Task 2: `TailscaleServeService` with explicit ownership file & provisional probe authority

- [ ] `packages/backend/src/services/tailscale-serve.ts` (new):
  - Adapted in plain Bun TypeScript (no Effect) from `t3code/packages/tailscale/src/tailscale.ts` (MIT attribution comment).
  - Injectable `runCli`, `probeHttp`, `schedule`, and `ownershipFile`.
  - Serialize every mutation (`enable`, `disable`, `reconcile`, port change, `shutdown`) through an internal promise queue; `reconcile(nextSettings)` is a no-op when `enabled` and `tailscalePort` are unchanged.
  - **Explicit ownership record (`<baseDir>/tailscale-serve-<instanceId>.json`) & bound loopback target:** derive the proxy target from the actual bound loopback host and port via `backendHttpOrigin(localPort)` (supporting both IPv4 `http://127.0.0.1:<port>` and IPv6 `http://[::1]:<port>` when `TASKFLOW_HOST=::1`). Store `{ magicDnsName, servePort, targetOrigin, backendUid, updatedAt }`.
    - Classify the `/` handler on `servePort` as `"none"` (no handler), `"ours"` (positively matches our recorded `magicDnsName` + `targetOrigin` + `servePort` from current or prior Taskflow run), or `"conflict"` (ANY other handler — live OR dead!). Never silently take over an unknown dead mapping!
    - When switching ports, tear down our recorded old port's `/` mapping before configuring the new port.
  - **Provisional probe authority:** during `enable(localPort, servePort)`:
    1. Set `provisionalProbeAuthority = { authority }` admitting ONLY non-upgrade `GET /` on that exact `magicDnsName` + port.
    2. Run `tailscale serve --bg --https=<servePort> ${backendHttpOrigin(localPort)}` and write the ownership record with `targetOrigin = backendHttpOrigin(localPort)`.
    3. Probe `GET https://<authority>/` (up to 5 retries, 1 s apart) against `backendBanner(identity)`.
    4. Promote to active `{ authority, origin, url }` on match; on failure clear provisional authority, roll back `--set-path=/ off`, and remove ownership record.
  - 30-second health/repair timer repairs ONLY `"none"` or `"ours"` (never `"conflict"`).
  - `disable()` and `shutdown()`: immediately clear active authority, invoke `onDeactivated()` (closing all mobile WebSockets), stop timer, and run `tailscale serve --https=<servePort> --set-path=/ off` + delete ownership file ONLY when `/` still positively matches our recorded mapping.
  - Startup reconciliation in `packages/backend/src/index.ts` runs strictly **after** `server.start()` resolves the bound `serverPort`.
- [ ] Write `packages/backend/src/services/__tests__/tailscale-serve.test.ts` exercising the **real `checkRequest` / HTTP fetch boundary** on port `443` and port `8443`, plus not-installed, stopped, https-disabled, unknown-live-conflict AND unknown-dead-conflict refusal, recorded-Taskflow-restart takeover, probe failure rollback, port switch, idempotent `reconcile`, and scoped teardown.

## Task 3: Origin-bound `MobileAuthService`, principal-scoped `auth.ts` / `ws/server.ts` / `router.ts`, and `/mobile/*` static hosting

- [ ] `packages/backend/src/services/mobile-auth.ts` (new):
  - Persists revocable mobile sessions in `config.mobileSessionsFile` (mode `0o600`, `writeFileAtomic`).
  - In-memory single-use pairing codes (32-byte base64url, SHA-256 hashed, 5 min TTL, max 5 active), sliding-window rate limit (10 attempts/min), atomic consume before minting session.
  - Returns an origin-bound opaque bearer token `id.secret` (SHA-256 hashed in storage, verified via `timingSafeEqual`, 90-day TTL). No cookies (avoids RFC 6265 cross-port leakage on shared MagicDNS hostnames).
  - Methods: `createPairingCode()`, `exchangeCode(code, deviceName)`, `verifyBearerToken(rawToken)`, `isSessionActive(mobileSessionId)`, `listDevices(connectedIds)`, `revokeDevice(id)`, `revokeAll()`.
- [ ] `packages/backend/src/ws/auth.ts`:
  - Discriminated `AuthVerdict`:
    - `{ ok: true; kind: "identity-probe" }` (non-upgrade `GET /` only)
    - `{ ok: true; kind: "mobile-public" }` (`GET /mobile`, `GET /mobile/*` non-upgrade, `POST /api/mobile/pair/exchange` ONLY when Tailscale active or `TASKFLOW_DEV=1` dev mobile enabled)
    - `{ ok: true; kind: "authenticated"; principal: "local" }` (master Bearer `apiToken`, WS `taskflow.auth.<apiToken>`, raw-file `?token=`, `/cdp/` HMAC)
    - `{ ok: true; kind: "authenticated"; principal: "mobile"; mobileSessionId: string }` (HTTP `Authorization: Bearer <mobileToken>` or WS subprotocol `["taskflow", "taskflow.mobile.<mobileToken>"]`; reject `taskflow.mobile.*` offered without `taskflow` just like `offersUnansweredToken`!)
    - `{ ok: true; kind: "authenticated"; principal: "sdk-agent"; sessionId: string; owner: SessionOwnerRef }` (from Section 1)
    - `{ ok: false; reason: "host" | "origin" | "credential" | "forbidden" }`
  - Exact authority & origin checks:
    1. **Host:** accept loopback on any port, OR exact case-insensitive `host:port` match to active `tailnet.authority` (for port 443, `host` or `host:443`; for port 8443, `host:8443`), OR (non-upgrade `GET /` only) exact match to `provisionalProbe.authority`.
    2. **Mobile origins:** mobile auth ONLY accepted when `tailscaleActive || devMobileLoopbackEnabled`. If `Origin` is present on a mobile request, it MUST equal exact `tailnet.origin` (or `http://localhost:5174` / same loopback origin under `TASKFLOW_DEV=1`); `file://` and `null` are rejected. Reject mobile tokens unconditionally on `/cdp/*`.
- [ ] `packages/backend/src/ws/mobile-policy.ts` (new), `packages/backend/src/ws/router.ts`, `packages/backend/src/api/router.ts`, and `packages/backend/src/ws/server.ts`:
  - Thread `principal: "local" | "mobile" | "sdk-agent"` (and `mobileSessionId` / `agentScope`) through HTTP and WS dispatch.
  - **Mobile HTTP allowlist:** allow ONLY `GET /api/mobile/auth/status` and `POST /api/mobile/auth/logout` (plus public `POST /api/mobile/pair/exchange` and `GET /mobile/*`). Return `403 Forbidden` for every other `/api/*` route (specifically blocking `/api/browser/tabs`, `/api/file/raw`, `/api/flow/artifact/*`, `/api/settings*`, `/api/sessions*`, `/api/system/*`).
  - **Mobile WS allowlist & strict request schemas:**
    - Allowed read RPCs: `SYSTEM_INFO`, `PROJECT_LIST`, `TASK_LIST`, `TASK_LIST_ARCHIVED`, `AGENTS_LIST`, `SETTINGS_GET`, `CODEX_MODELS`, `OPENCODE_MODELS`, `KIMI_MODELS`, `ANTIGRAVITY_MODELS`, `SDK_PENDING_REQUESTS_LIST`, `GIT_STATUS`, `GIT_DIFF_FILE`, `GIT_DIFF_FILE_CONTENT`.
    - Scoped write/action RPCs:
      - `TASK_CREATE`: reject caller-supplied `initCommand` (derive strictly from desktop-configured `project.defaultInitCommand`); validate active `projectId`.
      - `TASK_DISABLE_FAILED_WORKTREE`: gated by the exact same shared `canDisableFailedWorktree(taskStore, taskId)` predicate as the handler (active root task is Failed OR root is already Disabled while any active or archived subtask under `rootTaskId` remains Failed).
      - `SESSION_CREATE`: reject caller-supplied `cwd`, `shell`, `editorId`, `filePath`, `line`, and `master: true`; require active task/project owner, `mode: "sdk"`, and `supportsSdkMode(type)`.
      - `SESSION_RESUME`, `SESSION_CLOSE`, `SESSION_RENAME`, and all `SDK_SESSION_*`: verify target session is an SDK session owned by an active task or project (never `master`, never archived, never CLI) at dispatch AND re-check inside `sessionQueue` right before applying queued mutations (`renameSession`, `closeClientSession`, `resumeSession`) AND right before returning async transcript/history/detail payloads (`SDK_SESSION_SUBSCRIBE`, `SDK_SESSION_HISTORY_PAGE`, `SDK_SESSION_ITEM_DETAIL`)!
      - `GIT_STAGE`, `GIT_UNSTAGE`, `GIT_COMMIT`, `GIT_PUSH`.
    - Deny all other WS types (`SETTINGS_UPDATE`, `MOBILE_*`, `BROWSER_*`, `DEV_SERVER_*`, `FLOW_*`, `SCHEDULE_*`, PTY messages, `TASK_DELETE`/`ARCHIVE`, `PROJECT_ADD/REMOVE/UPDATE`, `MASTER_SESSIONS_LIST`).
  - **Dispatch-time revocation guard:** synchronously verify `(tailscaleActive || devMobileLoopback) && mobileAuth.isSessionActive(mobileSessionId)` before executing any mobile WS message; if invalid, close socket `4401` and refuse dispatch.
  - **Owner-scoped mobile broadcasts, direct subscriptions & pending-request lists:** filter broadcasts sent to `principal === "mobile"` sockets by event type AND current owner scope (suppressing `TERMINAL_OUTPUT`, `BROWSER_*`, `DEV_SERVER_*`, `SYSTEM_CLIENTS`, and any `SESSION_STATUS` / `SESSION_EXITED` / `SDK_PENDING_REQUESTS_CHANGED` belonging to `master` or non-active sessions). Enforce the same current-owner visibility on direct `sendToClient` transcript delivery and `MSG.SDK_PENDING_REQUESTS_LIST` responses for `principal === "mobile"`, and immediately unsubscribe mobile clients when `moveSession` moves a session to `master` or another ineligible owner.
  - Add `disconnectByMobileSession(id)`, `disconnectAllMobileSessions()`, and `connectedMobileSessionIds()` to `createServer`.
  - Add safe static `/mobile/*` handler (`config.mobileDir`) with `resolve()` prefix containment, MIME types, `no-cache` on `index.html`, immutable cache on `/mobile/assets/*`, SPA fallback for extensionless `/mobile/*`, and strict `Content-Security-Policy` (`default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self' wss: ws:; img-src 'self' data: blob:; frame-ancestors 'none'`).
- [ ] `packages/backend/src/api/routes/mobile-routes.ts` & `packages/backend/src/handlers/mobile.ts` (new, wired in `api/routes.ts` and `index.ts`):
  - HTTP: `POST /api/mobile/pair/exchange` (returns `{ ok: true, token, device }`, sets no cookie), `GET /api/mobile/auth/status`, `POST /api/mobile/auth/logout`.
  - WS (local principal only): `MSG.MOBILE_STATUS`, `MSG.MOBILE_PAIR_CREATE`, `MSG.MOBILE_DEVICES_LIST`, `MSG.MOBILE_DEVICE_REVOKE`, `MSG.MOBILE_DEVICES_REVOKE_ALL`.
  - Reconcile `settings.mobileAccess` AFTER `server.start()` binds `serverPort` and in `settingsStore.onUpdated`; call `tailscaleServe.shutdown()` on graceful exit.
  - **Mandatory atomic `sdk-agent` token revocation:** `revokeDevice(id)` and `revokeAll()` MUST call `sdkSessionManager.revokeAgentTokensForMobileSession(id)` / `revokeAllMobileAgentTokens()` sweeping BOTH live AND starting sessions immediately. `SdkSessionManager` atomically re-checks `mobileAuth.isSessionActive(mobileSessionId)` at token minting AND inside the synchronous critical section right before invoking a driver for any mobile control (`prompt` / `respond-request` / `set-config`) while recording `associatedMobileSessionIds`.
- [ ] Write tests:
  - `packages/backend/src/services/__tests__/mobile-auth.test.ts`: single-use consumption, TTL expiry, 10/min rate limit, mode `0o600`, revoke & revokeAll.
  - `packages/backend/src/ws/auth.mobile.test.ts`: exact host:port match vs wrong port `403`, IPv6 `[::1]` target origin matching, provisional probe accepts ONLY `GET /`, mobile auth rejects `file://`/`null`, mobile subprotocol without `taskflow` rejected, mobile denied on `/cdp/*` AND `GET/POST /api/browser/tabs`, mobile `TASK_CREATE` rejects `initCommand`, mobile `TASK_DISABLE_FAILED_WORKTREE` accepted via shared `canDisableFailedWorktree` when root is failed OR when retrying a partially-failed active/archived subtask family from the Disabled root and rejected on pending/ready/fully-disabled, mobile `SESSION_CREATE` rejects `cwd`/`master`/`cli`, mobile SDK RPCs reject `master` & CLI sessions, moving an active session to `master` while a mobile rename or history read is in flight rejects the mutation/response (move-during-request regression test) and stops direct transcript delivery + hides it from `SDK_PENDING_REQUESTS_LIST`, revocation regression suite asserting: (a) revoking pairing while the first mobile control (`prompt`) on a desktop-started session is queued aborts before driver invocation, (b) pre-mint revocation during mobile launch/resume prevents token issuance altogether, (c) post-mint / pre-live revocation tested through the real HTTP boundary using distinct fixtures:
    - **Fresh mobile `SESSION_CREATE` (with AND without an initial `prompt`, task-owned):** assert the minted `sdk-agent` token succeeds (`200`) on `GET /api/sessions/:sessionId/owner` (`{ taskId, projectId }`) and task-log before revocation, then revoke while the owner file write is suspended and assert: the uncommitted fresh ref is omitted from `TASK_LIST` during/after rollback, the same token returns `401`, no ref remains on disk, no live broadcast is emitted, driver teardown completes outside `sessionQueue`, and zero prompts are invoked;
    - **Task-owned mobile `SESSION_RESUME` (`{ sessionId }`):** assert `{ taskId, projectId }` owner lookup and task-log succeed (`200`) before revocation and return `401` after revocation (including when the driver exits during the suspended write, asserting queued `onExit` sees `launch.aborted` and preserves the restored `interrupted` ref + `.sdk.jsonl` so a later valid resume succeeds), AND run the two isolated paused-`TASK_LIST` assertions: (i) release a paused read that captured attempt #1's on-disk live ref AFTER rollback and retry #2 under the **same task** (isolating `generation` matching), and (ii) capture retry #2's published ref BEFORE a move, release after moving to a destination task (isolating `ownerKey` matching), verifying it appears ONLY under the destination;
    - **Project-owned mobile `SESSION_RESUME` (`{ sessionId }`):** assert `{ projectId }` owner lookup succeeds (`200`) before revocation and returns `401` after, AND run the same two isolated paused-`PROJECT_LIST` assertions (same-project `generation` check after retry #2, and post-move `ownerKey` check after moving retry #2 to a destination project), and (d) live revocation returns `401` on task-log across mobile launch, mobile resume, and desktop-started-then-mobile-controlled sessions; master session status events suppressed from mobile broadcasts, dispatch-time revocation + immediate `4401` close on revoke/expiry/disable, `/mobile/*` CSP header + path traversal rejection.

## Task 4: Desktop Settings UI for Mobile Access and QR Pairing

- [ ] `packages/ui/src/lib/qr-svg.ts` (new): zero-dependency QR code matrix + SVG builder (or adapt `t3code`'s pure QR matrix encoder with MIT attribution) rendering crisp offline inline SVGs.
- [ ] `packages/ui/src/components/settings/sections/MobileAccessSection.tsx` (new, mounted in `SettingsModal.tsx` for local primary backend only, like `AccessTokenRow`):
  - Switch: **"Enable Mobile Companion (Tailscale HTTPS)"** (`mobileAccess.enabled`).
  - Input: **"Tailscale HTTPS Port"** (`mobileAccess.tailscalePort`, default `443`, hint suggesting `8443` on conflict).
  - Live status banner (`MSG.MOBILE_STATUS` / `MSG.MOBILE_STATUS_CHANGED`): shows active URL or actionable diagnostic message.
  - **"Pair Mobile Device"** button -> `MSG.MOBILE_PAIR_CREATE` -> modal with inline QR SVG, copyable link, and 5-minute countdown.
  - **Paired Devices** list (`MSG.MOBILE_DEVICES_LIST`): device name, last seen, live connected indicator, **Revoke**, and **Revoke All**.
- [ ] Write `packages/ui/src/components/settings/sections/MobileAccessSection.test.tsx` (happy-dom, run solo).

## Verification & commit

```bash
bun test packages/backend/src/services/__tests__/tailscale-serve.test.ts
bun test packages/backend/src/services/__tests__/mobile-auth.test.ts
bun test packages/backend/src/ws/auth.mobile.test.ts
bun test packages/ui/src/components/settings/sections/MobileAccessSection.test.tsx
bun run --filter @taskflow/shared typecheck
bun run --filter @taskflow/backend typecheck
bun run --filter @taskflow/ui typecheck
bun run --filter @taskflow/tui typecheck
bun run lint
bun fmt <changed files>
```

Commit message: `feat(backend,ui): add Tailscale HTTPS serve, origin-bound mobile auth, and Settings UI`
