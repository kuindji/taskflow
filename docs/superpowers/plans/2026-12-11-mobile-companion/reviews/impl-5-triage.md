# Section 5 implementation review triage

## Round 1 (`reviews/impl-5-review.md`, `gpt-6.2-sol`)

All four findings were verified against the codebase and confirmed. Zero P0/P1 blockers.

1. **[P2] Preserve SDK attention status when opening the tab — Confirmed & fixed.**
   - `setActiveTab` (`packages/ui/src/stores/session-store.ts`) and `onWindowFocusChanged` (`packages/ui/src/stores/session-subscriptions.ts`) previously cleared `"attention"` on focus for all tabs, causing `SdkSessionPlaceholderPane` to show `Idle` while still showing pending approvals.
   - Fix: skip focus-driven `"attention"` clearing whenever `sessionMode === "sdk"` so SDK status remains authoritatively driven by backend events. Covered in `packages/ui/src/stores/session-sync.sdk.test.ts`.

2. **[P2] Clear desktop status when another client closes an SDK session — Confirmed & fixed.**
   - Explicit close of Claude SDK sessions suppresses `onExit`, so desktop receives the owner sync without `MSG.SESSION_EXITED` and left stale `sessionStatus` / `pendingRequestsBySession` entries behind.
   - Fix: added `pruneRemovedSdkSessions` in `packages/ui/src/stores/session-store.ts` across `syncWithTasks`, `syncWithProjects`, and `syncWithMasterSessions` to clear `sessionStatus`, `pendingRequestsBySession`, and activity tracking whenever an SDK tab disappears from all workspaces. Covered in `packages/ui/src/stores/session-sync.sdk.test.ts`.

3. **[P2] Restore SDK status when the desktop connects — Confirmed & fixed.**
   - `MSG.SDK_PENDING_REQUESTS_LIST` returned only pending approval counts, leaving live `"working"` / `"attention"` SDK status missing on initial connect or stale after reconnect.
   - Fix: added optional `statuses?: Record<string, SessionStatus>` to `SdkPendingRequestsListResponse` (`packages/shared/src/types/sdk.ts`), implemented principal-scoped `SdkSessionManager.getGlobalSessionStatuses` (`packages/backend/src/services/sdk/sdk-session-manager.ts`) and wired it into `MSG.SDK_PENDING_REQUESTS_LIST` (`packages/backend/src/handlers/session.ts`), and reconciled `sessionStatus` per backend in `useSessionStore.fetchPendingRequests`. Covered in `sdk-session-manager.test.ts` and `session-sync.sdk.test.ts`.

4. **[P2] Keep Monaco's document listeners out of the SDK store test — Confirmed & fixed.**
   - Importing `requestCloseTab` in `session-sync.sdk.test.ts` transitively loaded `monaco-editor`, registering a global WebKit clipboard click listener in happy-dom that broke `ConnectionOverlay.test.tsx` when run in the same process.
   - Fix: removed `close-tab` / `terminal-lifecycle` imports from `session-sync.sdk.test.ts` and moved the `requestCloseTab` SDK test into the solo component test `SdkSessionPlaceholderPane.test.tsx`. Verified `bun test packages/ui/src/stores/session-sync.sdk.test.ts packages/ui/src/components/ConnectionOverlay.test.tsx` passes cleanly.

## Round 2 (Neon review session `1a671fe0-d12d-4bcc-9a50-9463e426adcb`)

Zero P0/P1 findings. One P2 regression and one P3 edge case confirmed and fixed; capped at 2 review rounds per `chain.md`.

1. **[P2] Moving an SDK session between owners wipes its live status and pending approval count — Confirmed & fixed.**
   - `pruneRemovedSdkSessions` in `packages/ui/src/stores/session-store.ts` inferred SDK session close from tab absence during `syncWithTasks` / `syncWithProjects` / `syncWithMasterSessions`. Because `moveSession` broadcasts the source owner before the destination owner (`packages/backend/src/services/session-lifecycle.ts:3163-3165`), the intermediate sync dropped `sessionStatus` and `pendingRequestsBySession` for moved SDK sessions.
   - Fix: removed `pruneRemovedSdkSessions` from `session-store.ts` and emitted `MSG.SESSION_EXITED` (`{ sessionId, exitCode: 0 }`) from backend `session-lifecycle.ts` after explicit `closeClientSession` Phase 3 and published `stopSession` SDK teardown so desktop's existing `MSG.SESSION_EXITED` handler clears status and pending counts authoritatively without affecting cross-owner moves. Covered in `session-sdk.test.ts` and `session-sync.sdk.test.ts`.

2. **[P3] `getGlobalSessionStatuses` does not skip `session.closed` entries — Confirmed & fixed.**
   - `SdkSessionManager.getGlobalSessionStatuses` only checked `!session.published`, so a session with `session.closed = true` still draining or retained after failed teardown could still report live status.
   - Fix: guarded with `if (!session.published || session.closed) continue;` to match `isLive()`. Covered in `sdk-session-manager.test.ts`.
