# Plan Review Round 3 Triage (TSK-11)

Reviewer: `gpt-6.2-sol` (`reviews/round-3.md`). Every finding below was checked against Taskflow `f2dcf667`.

## Blockers

1. **Moving an SDK session to Master leaves active mobile subscribers streaming & `SDK_PENDING_REQUESTS_LIST` unfiltered** — **confirmed** (`session-lifecycle.ts:1086`). Fix: apply the active task/project owner check on direct `sendToClient` SDK event delivery and `SDK_PENDING_REQUESTS_LIST` for `principal === "mobile"`, and immediately unsubscribe all mobile clients from a session when `moveSession` moves it to `master` or another ineligible owner. (Spec §4, S01, S06)
2. **Pairing revocation must mandatorily revoke derived `sdk-agent` tokens** — **confirmed** (`Section 06:78` used conditional wording; `Section 01` only linked mobile-originated sessions). Fix: track `associatedMobileSessionIds` on every live SDK session across mobile launch, mobile resume, AND mobile control (`prompt` / `respond-request` / `set-config`) of desktop-started sessions; `revokeDevice(id)` and `revokeAll()` mandatorily revoke all associated `sdk-agent` tokens immediately; add a test asserting an otherwise valid task-log HTTP request fails with `401` right after revocation. (Spec §3 & §4, S01, S06)

## Majors

1. **In-flight launches racing `drainOwnerSessionsForRemoval` & missing desktop `handlers/project.ts:58`** — **confirmed** (`session-lifecycle.ts:420,749`, `handlers/project.ts:58`). Fix: register every in-flight launch under the same `removingOwners` fence (`startingByOwner`) before async spawn so `drainOwnerSessionsForRemoval` snapshots and settles/cancels both persisted sessions AND in-flight launches outside the owner lock; wire desktop `handlers/project.ts` (`MSG.PROJECT_REMOVE`) into `drainOwnerSessionsForRemoval` and test the race. (Spec §1, S01)
2. **Failed init command (timeout OR nonzero exit) can still auto-start on mobile/desktop** — **confirmed** (`worktree-setup.ts:103,174`, `pending-task-starts.ts:29` treats `!task.worktree.enabled` as ready to fall back to main checkout!). Fix: add `setupError?: string` on `TaskWorktree`; persist `setupError` (keeping `path: null`) on timeout (after stopping init shell), nonzero exit, or worktree creation error; update BOTH desktop `pending-task-starts.ts` and mobile New Task auto-start to cancel pending launches and display `setupError` requiring an explicit launch choice. (Spec §1, S01, S08)
3. **Dropped approval event skipped permanently on resync** — **confirmed**. Advancing `lastSequence` past a gap lets a later delta resubscribe skip the dropped `request.opened`. Fix: client advances `lastSequence` ONLY on contiguous sequences (`event.sequence === lastSequence + 1`); any sequence gap (`> lastSequence + 1`) OR server `MSG.SDK_SESSION_RESYNC` requests a fresh full snapshot (omitting `afterSequence`); test a dropped `request.opened` followed by a delivered event. (Spec §2, S07)
4. **Codex `approvalsReviewer: "user"` required for interactive Taskflow policy** — **confirmed** (`settings-store.ts:84` defaults to `on-request`, and Codex `0.177.1` defaults eligible sessions to `auto_review`). Fix: explicitly pass `approvalsReviewer: "user"` on `thread/start`, `thread/resume`, and `turn/start` whenever Codex approval policy is interactive (`untrusted` / `on-request` and not bypass). (Spec §3, S03)
5. **ACP v2 turn completion via `state_update` (`state: "idle"`, optional reason)** — **confirmed**. Fix: split completion rules explicitly — v1 ends turns on `session/prompt` response (`stopReason`), while v2 treats `session/prompt` response as insertion ack and completes the turn on `state_update` with `state: "idle"` (with optional reason); add unit test for v2 `state: "idle"` without reason. (Spec §3, S04)
6. **Direct Electron packaging scripts skipping stale rebuilds + Windows quit verification** — **confirmed** (`electron/package.json:12`, `electron/src/main.ts:383`). Fix: direct Electron packaging/dist/portable/publish scripts always rebuild `packages/mobile` (`bun run --cwd .. build:mobile`), verify packaged serving through Electron's real spawn path per supported OS (macOS locally, Windows/Linux in platform check/CI), and verify Windows Electron quit waits on `POST /api/system/shutdown` with an active turn + pending approval. (S01, S08)

## Minors

1. **TUI `AppSettings` test fixtures (`packages/tui/src/settings/store.test.ts:6`, `packages/tui/src/opentui/test-helpers.ts:78`)** — **confirmed**. Folded into Sections 06 and 10 alongside `@taskflow/tui` typechecks.
2. **Tailscale Serve target hardcoded `127.0.0.1` instead of bound loopback host (`[::1]` support)** — **confirmed** (`ws/server.ts:84`, `backend-host.test.ts:19`). Folded into Spec §4 and Section 06 using `backendHttpOrigin(serverPort)`.

## Cap decision

Round 3 cap reached after folding all 10 confirmed findings into the spec, plan index, and sections. Stopping plan review for owner review (owner can either approve starting Section 1 or request one extra confirmation round).
