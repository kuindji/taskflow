# Section 3: hidden SDK schedule runs

**Files**
- Modify: `packages/shared/src/types/task.ts`, `packages/backend/src/services/{session-lifecycle,instance-filter,closed-chat-policy}.ts`, `services/sdk/sdk-session-manager.ts`, `packages/backend/src/index.ts`
- Test: new `packages/backend/src/services/__tests__/schedule-sdk.test.ts`; `services/sdk/__tests__/sdk-session-manager.test.ts`

**Consumes:** `ScheduleLaunch.sessionMode`, `savedModeLaunch` (section 1), `closeManagedSession` (section 2).

**Produces**
```ts
// SessionRef: a chat Taskflow runs in the background. Never shown while open; gone from the history entry.
internal?: true;
// registerLiveSession params, copied to LiveSdkSession
internal?: boolean;
// SessionLifecycle, called once at start-up before the server listens
retireStaleInternalChats(): Promise<void>;
```

## Task 3.1: a chat nobody sees

- [ ] Tests, with `createSession({ owner: { projectId }, type: "claude", mode: "sdk", internal: true, prompt })`:
  - The stored project has the ref with `internal: true`; `filterProjectSessions` and every broadcast project payload leave it out.
  - Through a turn and a `request.opened` event, no `SESSION_STATUS`, `SDK_PENDING_REQUESTS_CHANGED` or `SESSION_EXITED` is broadcast, the tray has no status for it, and `SDK_PENDING_REQUESTS_LIST` doesn't have it for `local` or `mobile`.
  - `isSessionMobileEligible` and `isSessionVisibleToMobileBroadcast` are false.
  - `listActivity()` leaves it out, so a restart waits for the schedule only and doesn't list the chat for resuming.
  - `onSessionExited` is called when the agent exits by itself.
- [ ] Implement. Drop `opts.internal` from `forcedCli` (`remoteControl` stays). `filterOwnerSessions` skips internal refs. In the manager, gate the broadcasts, `setTrayStatus`, the four principal listings and `listActivity` on `session.internal`. Move `onSessionExited` out of the `!opts.internal` block. A hidden project is not unhidden for an internal run.
- [ ] Run, commit.

## Task 3.2: ending in history

- [ ] Tests:
  - A scheduled SDK run that calls `handleComplete` is in the project's closed chats with label `[Scheduled] <name>` and no `internal`; `runningSessionId` is null and `lastError` is null.
  - A timeout closes it with `Timed out after N minutes`, also while a request is open.
  - An agent that exits by itself gives `Agent exited unexpectedly with code N`.
  - `retireStaleInternalChats` moves an internal ref of an earlier boot into history and leaves other instances' refs alone.
  - Restoring that chat gives an ordinary visible one.
  - A schedule without a mode still runs as CLI under an SDK default, and an SDK action gives its schedule an SDK run.
- [ ] Implement. `closedChatEntry` strips `internal`. The scheduler's `spawnSession` in `index.ts` spreads `savedModeLaunch(sessionMode, sessionType)`. `retireStaleInternalChats` runs `retireQueued` for each such ref, after `closedChats` has loaded.
- [ ] Run the new file and the scheduler tests (`rg -l SchedulerService packages/backend/src -g '*.test.ts'`). Commit.
