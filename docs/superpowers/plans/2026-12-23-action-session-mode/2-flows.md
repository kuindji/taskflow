# Section 2: SDK flow steps

**Files**
- Modify: `packages/backend/src/services/{session-lifecycle,flow-runner}.ts`, `packages/backend/src/index.ts`
- Test: `packages/backend/src/services/__tests__/{session-mode-resolution,flow-runner}.test.ts`, new `flow-sdk.test.ts` (on `createSdkSessionHarness`)

**Consumes:** `savedModeLaunch` (section 1).

**Produces**
```ts
// SessionLifecycle: ends a session Taskflow itself started, terminal or chat. Never rejects.
// `self`: the session is asking for it through a request that is about to be answered.
closeManagedSession(sessionId: string, opts?: { self?: boolean }): Promise<void>;
// FlowRunnerDeps and SchedulerDeps
closeSession(sessionId: string, opts?: { self?: boolean }): void;
// SpawnSessionOpts in flow-runner.ts
sessionMode?: SavedSessionMode;
```

## Task 2.1: launch

- [ ] Tests: `createSession({ flow, mode: "sdk", type: "claude" })` gives a chat whose ref has `flow` and whose driver env has `TASKFLOW_FLOW_ID` and `TASKFLOW_ACTION_ENTRY_ID`. Its system prompt includes the flow block. A flow with no mode is still CLI under an SDK default. Shell and editor still reject SDK.
- [ ] Implement in `session-lifecycle.ts`: drop `opts.flow` from `forcedCli`; in the SDK branch pass `!!flow` to `buildSystemPrompt`, set the two env values and store `flow` on the ref. `closedChatEntry` already strips it.
- [ ] Run, commit.

## Task 2.2: run and close

- [ ] Tests in `flow-sdk.test.ts`, with a two-step flow whose steps are SDK:
  - `handleActionComplete` from step 1's chat starts step 2, and step 1's chat ends up closed, in history, once.
  - Through the real `POST /api/flow/action-complete` route with a slow launch of step 2: step 1's chat is not closed before the response is sent. The same for `/api/flow/complete`. When step 2 fails to launch, step 1's chat is closed all the same.
  - A pause while the step's chat is being resumed ends with the run paused and nothing waiting forever.
  - Pause, skip, jump and stop each close the running chat.
  - The agent process exits by itself: the step is `failed` and the run `paused`.
  - After a restart (interrupted ref, `recoverInterruptedRuns`), resuming the chat sets the run to `running`, and `action complete` still works.
- [ ] Implement. `resolveAction` returns `sessionMode`; `launchAction` passes it on; `index.ts` spreads `savedModeLaunch(...)`. `closeManagedSession` closes a live terminal through `ptyManager.close`, otherwise calls `closeClientSession`; it logs a failure and does nothing once shutdown has begun. Both `closeSession` deps in `index.ts` become `(id) => void dataDirGate.track(sessionLifecycle.closeManagedSession(id), "Closing a session")`: the runner must not await it, because it holds the owner lock. `handleActionComplete` and `completeFlow` ask for the close last, in a `finally`, with `self: true`; `closeManagedSession` then waits `SELF_CLOSE_DELAY_MS` (shared with the `/done` route) for a chat. Terminals close at once, as today.
- [ ] Every `onSessionExited` callback in `index.ts` that calls the runner or the scheduler, and `setRecoveredSessionExitHandler`, goes through `dataDirGate.track`, so a restart waits for what it saves. Test with a delayed store write.
- [ ] Run `bun test` on the three files and `flow-integration.test.ts`. Commit.
