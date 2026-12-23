# Section 2: SDK flow steps

**Files**
- Modify: `packages/backend/src/services/{session-lifecycle,flow-runner}.ts`, `packages/backend/src/index.ts`
- Test: `packages/backend/src/services/__tests__/{session-mode-resolution,flow-runner}.test.ts`, new `flow-sdk.test.ts` (on `createSdkSessionHarness`)

**Consumes:** `savedModeLaunch` (section 1).

**Produces**
```ts
// SessionLifecycle: ends a session Taskflow itself started, terminal or chat. Never rejects.
closeManagedSession(sessionId: string): Promise<void>;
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
  - Pause, skip, jump and stop each close the running chat.
  - The agent process exits by itself: the step is `failed` and the run `paused`.
  - After a restart (interrupted ref, `recoverInterruptedRuns`), resuming the chat sets the run to `running`, and `action complete` still works.
- [ ] Implement. `resolveAction` returns `sessionMode`; `launchAction` passes it on; `index.ts` spreads `savedModeLaunch(...)`. `closeManagedSession` closes a live terminal through `ptyManager.close`, otherwise calls `closeClientSession`; it logs a failure and does nothing once shutdown has begun. Both `closeSession` deps in `index.ts` become `(id) => void dataDirGate.track(sessionLifecycle.closeManagedSession(id), "Closing a session")`: the runner must not await it, because it holds the owner lock and the caller may be the chat itself.
- [ ] Run `bun test` on the three files and `flow-integration.test.ts`. Commit.
