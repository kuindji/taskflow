# Section 3: hidden SDK schedule runs

**Files**
- Modify: `packages/shared/src/types/task.ts`, `packages/backend/src/services/{session-lifecycle,instance-filter,closed-chat-policy}.ts`, `services/sdk/sdk-session-manager.ts`, `packages/backend/src/index.ts`
- Test: new `packages/backend/src/services/__tests__/schedule-sdk.test.ts`; `services/sdk/__tests__/sdk-session-manager.test.ts`

**Consumes:** `ScheduleLaunch.sessionMode`, `savedModeLaunch` (section 1), `closeManagedSession` (section 2).

**Produces**
```ts
// SessionRef: a chat Taskflow runs in the background. Never shown while open; gone from the history entry.
internal?: true;
// SdkSessionManager. Set by beginSessionLaunch({ internal: true }), so it holds while starting,
// live and closing; lifecycle forgets it after the chat is retired, or when its launch failed.
isInternal(sessionId: string): boolean;
// What the scheduler's spawnSession returns: `start` sends the prompt.
// Only for a run that became a chat. A rejection ends the run with that error.
interface SpawnResult { sessionId: string; isShell: boolean; start?: () => Promise<void> }
// SessionLifecycle: the first prompt of an internal chat, which createSession doesn't send.
startInternalChat(sessionId: string, prompt: string): Promise<void>;
// SessionLifecycle, called once at start-up before the server listens
retireStaleInternalChats(): Promise<void>;
```

## Task 3.1: a chat nobody sees

- [ ] Tests, with `createSession({ owner: { projectId }, type: "claude", mode: "sdk", internal: true, prompt })`:
  - The stored project has the ref with `internal: true`; `filterProjectSessions` and every broadcast project payload leave it out.
  - Through a turn and a `request.opened` event, no `SESSION_STATUS`, `SDK_PENDING_REQUESTS_CHANGED` or `SESSION_EXITED` is broadcast, the tray has no status for it, and `SDK_PENDING_REQUESTS_LIST` doesn't have it for `local` or `mobile`. The same while it starts, and from an open request through the timeout to the end of the teardown.
  - `moveSession` refuses it.
  - `isSessionMobileEligible` and `isSessionVisibleToMobileBroadcast` are false.
  - `listActivity()` leaves it out, also while it starts, so a restart waits for the schedule only and doesn't list the chat for resuming.
  - `onSessionExited` is called when the agent exits by itself.
- [ ] Implement. Drop `opts.internal` from `forcedCli` (`remoteControl` stays). `filterOwnerSessions` skips internal refs. In the manager, gate every global broadcast (`enterClosing` and `cancelPendingRequests` too), the tray calls, the four principal listings and `listActivity` on `isInternal`; `stopAndRetire` skips `SESSION_EXITED`. Move `onSessionExited` out of the `!opts.internal` block.
- [ ] Run, commit.

## Task 3.2: ending in history

- [ ] Tests:
  - The prompt goes out only after the run is stored and its timeout set: with a delayed schedule write, a completion right after the prompt still ends the run without an error.
  - A prompt the chat refuses (an empty one) ends the run at once with that error, and closes the chat.
  - A restart hold that begins during the condition check or while the agent starts doesn't stop the prompt; a shutdown does.
  - Through the real `/api/schedules/complete` route, the chat is not closed before the response is sent.
  - A chat without a turn is deleted, not kept, like any other empty chat; the schedule shows why.
  - A scheduled SDK run that calls `handleComplete` is in the project's closed chats with label `[Scheduled] <name>` and no `internal`; `runningSessionId` is null and `lastError` is null.
  - A timeout closes it with `Timed out after N minutes`, also while a request is open.
  - An agent that exits by itself gives `Agent exited unexpectedly with code N`.
  - `retireStaleInternalChats` moves an internal ref of an earlier boot into history and leaves other instances' refs alone.
  - Restoring that chat gives an ordinary visible one.
  - A schedule without a mode still runs as CLI under an SDK default, and an SDK action gives its schedule an SDK run.
- [ ] Implement. `closedChatEntry` strips `internal`. `execute` calls `result.start` after recording the run and arming the timeout. In the manager, one method replaces the reads of `sendingHeld` for a session: `isHeld(session) = this.stopping || (this.sendingHeld && !this.isInternal(session.sessionId))`. `handleComplete` closes last, with `self: true`. `SchedulerDeps` gets `track`, used for the timeout's `finishRun`, the early-exit replay and a failed `start`. `finishRun` closes once. The scheduler's `spawnSession` in `index.ts` spreads `savedModeLaunch(sessionMode, sessionType)`. `retireStaleInternalChats` runs `retireQueued` for each such ref, after closed-chat and move repair and before `restartResumer.load()`.
- [ ] Run the new file and the scheduler tests (`rg -l SchedulerService packages/backend -g '*.test.ts'`). Commit.
