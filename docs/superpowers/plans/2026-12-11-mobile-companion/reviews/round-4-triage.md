# Plan Review Round 4 Triage (TSK-11)

Reviewer: `gpt-6.2-sol` (`reviews/round-4.md`). Every finding below was checked against Taskflow `f2dcf667`.

## Blockers

1. **Mobile session action outliving its owner check during a concurrent move** — **confirmed** (`session-lifecycle.ts:1099,1123`). Fix: pass `principal` into queued session mutations (`renameSession`, `closeClientSession`, `resumeSession`, `SdkSessionManager` actions) and re-check mobile active-task/project eligibility INSIDE `sessionQueue` right before applying mutations AND right before returning async transcript/history/detail payloads (`SDK_SESSION_SUBSCRIBE`, `SDK_SESSION_HISTORY_PAGE`, `SDK_SESSION_ITEM_DETAIL`); add a move-during-rename / move-during-history-read regression test. (Spec §4, S01, S06)
2. **In-flight mobile launch or resume issuing a child `sdk-agent` token after pairing revocation** — **confirmed** (`session-lifecycle.ts:489,936`). Fix: record `associatedMobileSessionIds` on `startingSessionIds` BEFORE async startup/resume work; atomically re-check `mobileAuth.isSessionActive(mobileSessionId)` at token issuance (aborting launch if revoked in flight); sweep BOTH live and starting sessions in `revokeAgentTokensForMobileSession` / `revokeAllMobileAgentTokens`; extend the `401` task-log test to cover mobile resume and mid-startup revocation. (Spec §3 & §4, S01, S06)

## Majors

1. **Owner removal missing an in-flight launch that settles during drain** — **confirmed** (`session-lifecycle.ts:665,749`). Fix: each `startingByOwner` entry tracks `{ sessionId, cancel, done }`, re-checks `removingOwners` under the owner lock before persisting refs, and contributes its resulting `sessionId` to the post-settle `stopSession` set before owner data is removed; add a test where an in-flight launch finishes spawning after the initial snapshot. (Spec §1, S01)
2. **`closeClientSession` not explicitly wired to awaited SDK teardown** — **confirmed** (`handlers/session.ts:73`, `session-lifecycle.ts:1008`). Fix: wire `closeClientSession(sessionId)` to `await stopSession(sessionId)` for SDK sessions and test via `MSG.SESSION_CLOSE` RPC that the driver exits, pending approvals clear, and the `sdk-agent` token is revoked. (S01)
3. **Worktree launch rules incomplete across disabled, pending, ready, and failed states** — **confirmed** (`task-store.ts:1100`, `Workspace.tsx:104`, `worktree-setup.ts:185`). Fix: specify all four states explicitly (disabled `!enabled` starts immediately in `project.path`; pending `enabled && !path && !setupError` blocks launch and is resumed on boot; ready `enabled && path && !setupError` launches in `worktree.path`; failed `enabled && !path && setupError` blocks launch, is excluded from `resumePendingWorktrees`, clears `Workspace.tsx` spinner to show `setupError`, cancels queued auto-starts on desktop/mobile, and offers explicit `MSG.TASK_DISABLE_FAILED_WORKTREE` fallback to main checkout allowed for both desktop and mobile). (Spec §1, S01, S06, S08)
4. **ACP v2 `idle` arriving before `session/prompt` ack and optional `stopReason` field** — **confirmed**. Fix: arm foreground turn tracking BEFORE sending `session/prompt`, handle `state_update { state: "idle", stopReason? }` arriving either before OR after the RPC acknowledgment (with or without `stopReason`), and test both orderings. (Spec §3, S04)
5. **Windows and Linux packaged verification must launch packaged Electron and exercise real Windows quit** — **confirmed** (`electron/src/backend-manager.ts:69`, `electron/src/main.ts:340`). Fix: require real packaged Electron spawn serving `/mobile/` assets on macOS, Windows, and Linux (macOS locally; Windows & Linux on CI/platform runners before release), and on Windows quit the packaged app with an active turn + pending approval asserting backend exits cleanly before the 5 s `kill()` fallback. (S08)

## Minors

1. **Plan index Review focus #5 still said `sequence > lastSequence`** — **confirmed**. Aligned to contiguous sequence advancement and fresh full snapshot on gap or `SDK_SESSION_RESYNC`.
2. **Spec and plan index still said "strictly to `127.0.0.1`"** — **confirmed**. Updated to "strictly to loopback (`resolveBackendHost()`, defaulting to `127.0.0.1` and supporting `::1`)".
3. **Section 06 & 10 omitted `NewTaskDialog.start-with.test.tsx:55` settings fixture** — **confirmed**. Added to both sections.

## Owner additions folded alongside Round 4

- **Mobile UI preview gate before building `packages/mobile`:** Added Task 0 in Section 08 (plus spec §5, index, `chain.md`, `handoff.md`) to build interactive iPhone-viewport HTML previews served over loopback in a Taskflow browser tab and stop at an owner gate for visual approval before coding `packages/mobile`.
- **Chained sessions use Neon:** Updated `chain.md` to launch chained sessions with `taskflow-cli agent run antigravity --model gemini-4-neon-high --effort high --mode accept-edits --dangerously-skip-permissions`.
