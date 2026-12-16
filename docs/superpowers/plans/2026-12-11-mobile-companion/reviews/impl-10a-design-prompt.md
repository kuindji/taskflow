You are reviewing a short design addendum before it is implemented. Read-only review; do not modify files.

Repository: Taskflow monorepo (Bun/TypeScript; backend in packages/backend, shared types in packages/shared, shared React session UI in packages/session-ui, desktop UI in packages/ui, mobile PWA in packages/mobile).

Design under review: docs/superpowers/plans/2026-12-11-mobile-companion/10a-interrupted-session-transcript.md

Context:
- Overall spec: docs/superpowers/specs/2026-12-11-mobile-companion-design.md (sections 2 "Subscriptions ... history paging, and frame budgets" and 4 "mobile boundary rules" are the relevant ones).
- Existing code to check the design against:
  - packages/backend/src/services/sdk/sdk-session-manager.ts (subscribe, buildSnapshot, getHistoryPage, getItemDetail, hydrateFromPersistedLines, assertMobileReadEligible, registerLiveSession)
  - packages/backend/src/services/session-lifecycle.ts (findSession, isSessionMobileEligible, isOwnerActiveForMobile, resumeSession three-phase queue, closeClientSession, moveSession, sessionQueue usage)
  - packages/backend/src/services/task-store.ts (readSdkSessionEvents, appendSdkSessionEvents, compaction)
  - packages/backend/src/ws/mobile-policy.ts, packages/backend/src/handlers/session.ts
  - packages/session-ui/src/store/sdk-session-store.ts (subscribe/runSync, loadOlderHistory, loadItemDetail, forgetSession)
  - packages/session-ui/src/components/SdkSessionView.tsx, packages/ui/src/components/workspace/SdkSessionPane.tsx, packages/mobile/src/screens/WorkspaceScreen.tsx

Goal: an interrupted (non-live) SDK session must show its persisted .sdk.jsonl transcript read-only under the Resume/Close banner on desktop and mobile, without weakening mobile security rules (owner-scoped eligibility, revocation, master/archived exclusion) or the byte budgets / paging, and without races against resume, close, move, or append.

Report only real problems: security holes, races, deadlocks (KeyedQueue is non-reentrant per key), state bugs in the client store transitions (interrupted -> live, live -> interrupted, stale responses), budget violations, or places where the design contradicts the existing code. For each finding give severity (P0 blocker / P1 major / P2 minor / P3 nit), the exact design line or code location, and a concrete failure scenario. Say explicitly if you find no P0/P1 issues. Keep it concise.
