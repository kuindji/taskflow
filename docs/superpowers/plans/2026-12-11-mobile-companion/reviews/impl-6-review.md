# Section 6 Implementation Diff Review (Neon Subagent R1 + R2)

Base commit: `a615a483`
Reviewer: Fresh Antigravity Neon (`gemini-4-neon-high`) subagents per owner instruction (2026-12-13 08:04 local, valid until 09:05 local).

## Round 1 (08:38 local)

Summary: 0 P0, 3 P1, 6 P2, 4 P3.

### P1
1. `packages/ui/src/components/settings/sections/MobileAccessSection.tsx:67,127-134`: Inline default `now = () => Date.now()` created a new function reference on every render, causing `[pairing, now]` `useEffect` to re-run `setTickNow(now())` and recreate `setInterval` continuously whenever the QR modal was open in production.
2. `packages/backend/src/services/tailscale-serve.ts:696-737,915-954`: `disable()` and `reconcile({ enabled: false })` waited behind `this.queue` instead of clearing `activeAuthority` and firing `onDeactivated()` synchronously, and `enableInternal()`/`probeEndpoint()` did not fence promotion against a concurrent disable.
3. `packages/backend/src/services/tailscale-serve.ts:511-519,983-1057`: `runHealthCheckInternal()` stopped the 30s repair timer on transient `queryTailscaleStatus()` outages, omitted `provisionalProbeAuthority` during MagicDNS rename probes, and left stale `"active"` state when repair `serve --bg` failed.

### P2
4. `packages/backend/src/api/routes/mobile-routes.ts:15-24`: Non-object JSON body (`null`, string, array, number) on unauthenticated `POST /api/mobile/pair/exchange` threw `TypeError` (500) instead of returning 400.
5. `packages/backend/src/services/tailscale-serve.ts:774-783,918-924,1069-1075`: Probe-failure rollback deleted the ownership file even if `serve --set-path=/ off` failed (orphaning Taskflow's own mapping into permanent `port-conflict`), and port switch proceeded even if tearing down the old port failed.
6. `packages/backend/src/ws/server.ts:299-305`: Authenticated `GET /mobile/*` short-circuit permitted `sdk-agent` principal to fetch `/mobile/*`.
7. `packages/backend/src/services/session-lifecycle.ts:2538-2545` & `packages/backend/src/services/sdk/sdk-session-manager.ts:2119-2127`: Unpublished/starting SDK sessions passed `isSessionVisibleToMobileBroadcast` and `getPendingRequestCounts`.
8. `packages/backend/src/index.ts:806-818`: `shutdown()` awaited unbounded `tailscaleServe.shutdown()` before `sessionLifecycle.prepareForShutdown()`, risking exceeding Electron's 5s quit budget on a hung `tailscaled`.
9. Test gaps: `move-during-request` history check ran after `movePromise` resolved, pre-mint revocation lacked `SESSION_RESUME` coverage, `devMobileLoopbackEnabled` isolation lacked a test, and `MobileAccessSection.test.tsx` only passed a constant `now` prop.

### P3
1. `sdk-session-manager.ts:1709`: Fail-open `!subscriber.mobileSessionId` check on mobile subscriber delivery.
2. `auth.ts:170`: Compare `origin === hostUrl.origin` strictly in `isAllowedMobileOrigin`.
3. `MobileAccessSection.tsx`: Catch and surface revoke errors and guard `refreshDevices` against stale `backendId` / unmount.
4. `tailscale-serve.ts:262-265`: Treat `TCP[port].HTTP === true` and `TerminateTLS !== undefined` as conflicts (without colliding with `TCP[port].HTTPS === true`).

## Round 2 (08:49 local)

Summary: **0 P0, 0 P1**, 2 P2, 3 P3. All Round 1 fixes verified sound.

### P2
1. `packages/backend/src/ws/auth.mobile.test.ts:1120-1159`: Flaky `move-during-request` test due to unhandled rejection window before `expectRejects`, unsynchronized `moveSession`/`renameSession` queue arrival, and shared `getTask` hook collision between rename and history checks.
2. `packages/backend/src/services/tailscale-serve.ts:1105-1121`: `runHealthCheckInternal()` left stale `activeAuthority` and `"active"` status when `tailscale serve status --json` failed (and stopped the repair timer on `not-installed` while still active).

### P3
1. `tailscale-serve.ts:831-855`: Failed port-switch teardown stopped the repair timer without scheduling recovery.
2. `session-lifecycle.ts:3043-3072`: `closeClientSession` Phase 3 broadcast `SESSION_EXITED` to mobile without checking whether the session had been published (`publishedLiveGenerations.has(sessionId)`).
3. `MobileAccessSection.tsx:163-180`: `handleCreatePairing` (and revoke handlers) lacked `activeBackendRef` guard on async completion.
