# Section 6 Implementation Review Triage

- **Round 1 (Neon subagent, 2026-12-13 08:38 local):** 0 P0, 3 P1, 6 P2, 4 P3 — **all confirmed and fixed.**
  - **P1 #1 (`MobileAccessSection.tsx`):** Hoisted `DEFAULT_NOW = () => Date.now()` to module scope and added a regression test mounting with no `now` prop and asserting `setInterval` is created once without render thrashing.
  - **P1 #2 (`tailscale-serve.ts`):** Added monotonic `mutationEpoch` and synchronous `deactivateAuthorityNow()` on `disable()` and `reconcile({ enabled: false })` before enqueuing CLI work; fenced `enableInternal()`, `probeEndpoint()`, and `runHealthCheckInternal()` against stale epochs; added mid-probe disable regression test.
  - **P1 #3 (`tailscale-serve.ts`):** Separated `clearActiveAuthority()` from `stopRepairTimer()` so transient outages retain the 30s repair timer and self-heal; set `provisionalProbeAuthority` whenever `activeAuthority` is null or its authority changed (MagicDNS rename); cleared active authority and reported error status when repair `serve --bg` fails; added tests covering all three paths.
  - **P2 #4 (`mobile-routes.ts`):** Validated plain object JSON body on `POST /api/mobile/pair/exchange` -> 400 on `null`/array/primitive; added test.
  - **P2 #5 (`tailscale-serve.ts`):** Routed probe-failure rollback through `teardownOwnedServePort` (retaining ownership record if `off` fails) and aborted port switch if old-port teardown fails; added test.
  - **P2 #6 (`ws/server.ts`):** Restricted authenticated `GET /mobile/*` short-circuit to `authCtx.principal !== "sdk-agent"`; added test.
  - **P2 #7 (`session-lifecycle.ts`, `sdk-session-manager.ts`):** Required `publishedLiveGenerations.has(sessionId)` in `isSessionVisibleToMobileBroadcast` and skipped unpublished/closed/closing sessions in `getPendingRequestCounts`; added test.
  - **P2 #8 (`index.ts`, `tailscale-serve.ts`):** Bounded `tailscaleServe.shutdown(1_500)` running in parallel with `sessionLifecycle.prepareForShutdown()` (with synchronous immediate deactivation at shutdown start).
  - **P2 #9 & P3 #1–#4:** Added in-flight history move-race test, pre-mint resume revocation test, `devMobileLoopbackEnabled` isolation test, default-`now` UI test; tightened fail-closed `mobileSessionId` check, exact `origin === hostUrl.origin`, `MobileAccessSection` revoke error handling + `activeBackendRef` guard, and `TCP[port]` `HTTP`/`TerminateTLS` conflict detection (preserving `HTTPS: true`).

- **Round 2 (Neon subagent, 2026-12-13 08:49 local):** **0 P0, 0 P1**, 2 P2, 3 P3 — **all confirmed and fixed.**
  - **P2 #1 (`auth.mobile.test.ts`):** Removed flakiness in `move-during-request` by attaching `expectRejects` immediately before releasing gates, enqueueing `moveSession` synchronously behind the blocker before dispatching `SESSION_RENAME`, waiting for `SESSION_RENAME`'s policy check to finish before installing the `SDK_SESSION_HISTORY_PAGE` hook, and verifying 10/10 consecutive runs pass.
  - **P2 #2 + P3 #1 (`tailscale-serve.ts`):** Cleared active authority and reported error status when `tailscale serve status --json` fails in `runHealthCheckInternal`, kept the repair timer running after failed port-switch teardown, and tore down any stale prior-port ownership record during health checks.
  - **P3 #2 (`session-lifecycle.ts`):** Gated `closeClientSession` mobile `SESSION_EXITED` visibility on `wasPublished` (`publishedLiveGenerations.has(sessionId)` before deletion).
  - **P3 #3 (`MobileAccessSection.tsx`):** Added `activeBackendRef` guards to `handleCreatePairing`, `handleRevokeDevice`, and `handleRevokeAll`.

**Outcome:** Clear after 2 review rounds (0 P0, 0 P1; all P2/P3 resolved and verified).
