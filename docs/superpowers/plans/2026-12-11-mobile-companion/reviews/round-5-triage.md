# Plan Review Round 5 Triage (TSK-11)

Reviewer: `gpt-6.2-sol` (`reviews/round-5.md`). Every finding below was checked against Taskflow `f2dcf667`.

## Blockers

1. **Queued mobile control on a desktop-started session can race pairing revocation** — **confirmed**. Fix: inside `SdkSessionManager`'s per-session control step, re-check `mobileAuth.isSessionActive(mobileSessionId)` AND record `associatedMobileSessionIds.add(mobileSessionId)` in one synchronous critical section right before invoking the driver (`sendPrompt` / `respondRequest` / `setConfig`), aborting without driver invocation if revoked. Test: (a) revocation while the first mobile control is queued, (b) pre-mint startup revocation preventing token issuance, and (c) post-mint / pre-live revocation causing `401` on a task-log request. (Spec §3 & §4, S01, S06)

## Majors

1. **Mobile `resumeSession` re-entering `sessionQueue` deadlocks non-reentrant `KeyedQueue`** — **confirmed** (`session-lifecycle.ts:940,753`, `keyed-queue.ts:8`). Fix: define explicit three-phase non-reentrant resume boundaries around `sessionQueue`: (1) inside `sessionQueue.run(sessionId)` check mobile eligibility/pairing/interrupted/fence and reserve `resumingSessionIds` + `startingByOwner` + `associatedMobileSessionIds`, then exit queue; (2) run async driver startup outside `sessionQueue`; (3) inside `sessionQueue.run(sessionId)` during persistence, revalidate reservation, fence, and mobile eligibility/pairing before committing `state: "live"` (tearing down on invalidation). (Spec §1, S01)
2. **Owner-removal integration test required an unreachable persist past the fence** — **confirmed** (`task-store.ts:931`). Fix: test the two reachable integration cases (ref committed before fence is stopped; in-flight start spawning when fence goes up is cancelled/re-checked and cleaned up) and test the defensive merge of a settled handle's `sessionId` separately in a unit test with a controlled settled handle. (S01)
3. **Failed-worktree fallback incomplete on desktop CLI launches and mobile `WorkspaceScreen`** — **confirmed** (`TaskCard.tsx:394`, `useRunMenu.ts:202`, `session-lifecycle.ts:430`, `08-mobile-companion-pwa.md:67,71`). Fix: reject ALL agent launches (both CLI and SDK, not only SDK) in `session-lifecycle.ts` when a task is in the Failed worktree state (`worktree.enabled && !worktree.path && Boolean(worktree.setupError)`), and surface persisted `task.worktree.setupError` + **"Use Main Checkout"** (`MSG.TASK_DISABLE_FAILED_WORKTREE`) inside mobile `WorkspaceScreen` as well as New Task. (Spec §1, S01, S08)

## Minors

1. **Packaged smoke test needs `TASKFLOW_DEV=1` with `TASKFLOW_UI_URL` unset** so the packaged binary runs while enabling the loopback `/mobile/*` gate on a fresh config — **confirmed** (`backend-manager.ts:63`). Folded into S08.
2. **Preview cleanup command needs `--pid <recorded-pid>`** (`taskflow-cli devserver remove --pid <recorded-pid>`) — **confirmed** (`taskflow-cli-bin.ts:1009`). Folded into S08.
3. **Neon handoff command must use `&&`** so `taskflow-cli session close` runs only after `taskflow-cli agent run` succeeds — **confirmed** (`taskflow-cli-bin.ts:49`). Folded into `chain.md`.
