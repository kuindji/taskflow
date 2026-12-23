# Section 1: saved mode

**Files**
- Modify: `packages/shared/src/types/{agent,flow,schedule}.ts`
- Create: `packages/shared/src/utils/saved-session-mode.ts`, `saved-session-mode.test.ts`
- Modify: `packages/backend/src/services/{flow-store,schedule-launch}.ts`, `api/routes/{flow,schedule}-routes.ts`, `handlers/schedule.ts`, `services/taskflow-cli.sh`, `services/taskflow-cli-bin.ts`, `taskflow-cli-{action,schedule}-commands.md`
- Test: `packages/backend/src/services/__tests__/{flow-store,session-mode-resolution}.test.ts`, `packages/backend/tests/api/{flow-routes,schedule-routes}.test.ts` (next to the existing API tests)

**Produces**
```ts
// agent.ts
type SavedSessionMode = SessionMode | "default";
function isSavedSessionMode(value: unknown): value is SavedSessionMode;
// saved-session-mode.ts
// cliFallback: run as CLI when the merged options rule SDK out, instead of failing.
interface SessionModeLaunch { mode?: SessionMode; useDefaultSessionMode?: true; cliFallback?: true }
function savedModeLaunch(saved: SavedSessionMode | undefined, type: SessionType): SessionModeLaunch;
```
`ActionDefinition`, `ActionInline`, `Schedule`, `ScheduleCreatePayload` get `sessionMode?: SavedSessionMode`; `ScheduleUpdatePayload` gets `sessionMode?: SavedSessionMode | null`. `CreateSessionOpts` and `SessionCreatePayload` get `cliFallback?: boolean`. `savedModeLaunch` is exported from the shared index.

## Task 1.1: the helper

- [ ] Test, then implement:
```ts
expect(savedModeLaunch(undefined, "claude")).toEqual({ mode: "cli" });
expect(savedModeLaunch("cli", "claude")).toEqual({ mode: "cli" });
expect(savedModeLaunch("sdk", "claude")).toEqual({ mode: "sdk", cliFallback: true });
expect(savedModeLaunch("default", "claude")).toEqual({ useDefaultSessionMode: true });
for (const saved of ["sdk", "default"] as const) {
    expect(savedModeLaunch(saved, "pi")).toEqual({ mode: "cli" });
    expect(savedModeLaunch(saved, "shell")).toEqual({ mode: "cli" });
}
```
- [ ] Run `bun test packages/shared/src/utils/saved-session-mode.test.ts`: PASS. Commit.

## Task 1.2: storage and routes

- [ ] Tests:
  - `POST` and `PATCH /api/flow-actions` and `/api/schedules` store `"sdk"`, and answer 400 for `"bogus"`.
  - `PATCH` of an action to `sessionType: "shell"` removes `sessionMode`.
  - A create without a mode stores none, over HTTP and WS.
  - `saveAction` without the field keeps the stored one; with a value it replaces it; to `shell` removes it. `saveFlow` does the same for inline steps, matched by entry ID. An older action save followed by a run is still SDK.
  - A name-only `PATCH` keeps the mode.
  - `FLOW_ACTION_SAVE` and `POST /api/flow-actions` reject an unknown mode.
  - WS `SCHEDULE_CREATE`/`SCHEDULE_UPDATE` keep the field; `null` in an update removes it. An update to `agentType: "shell"` removes it too, over HTTP and WS.
  - `assertValidFlowDefinition` rejects an inline step with an unknown `sessionMode`.
  - `POST /api/flow-actions/:id/run`: an SDK action gives a session with `mode: "sdk"`; an action without a mode gives CLI under an SDK machine default; `"default"` follows it.
  - `createSession({ type: "antigravity", mode: "sdk", cliFallback: true })` gives CLI with Remote Control on, in the options or in the machine's settings; without `cliFallback` it fails as today. The WS create passes `cliFallback` on and has it in the launch fingerprint. A phone's `cliFallback` is ignored: phones only get chats.
- [ ] Implement. Keeping the stored mode happens inside the store's mutation. `ActionDefinitionPatch` includes `sessionMode`. The run route spreads `savedModeLaunch(action.sessionMode, action.sessionType)` into `createSession`. `ScheduleLaunch` gets `sessionMode: SavedSessionMode | undefined`, the action's when there is one, else the schedule's; section 3 uses it.
- [ ] Run the three test files. Commit.

## Task 1.3: taskflow-cli

- [ ] Add `--mode cli|sdk|default` to `action create`, `action update`, `schedule create`, `schedule update`, in both implementations. Both creates without it send `"default"`, except for shell. Any other value prints `Error: --mode must be cli, sdk or default` and exits 1. Update the usage lines and the two docs.
- [ ] Extend the existing CLI script tests (`rg -l 'taskflow-cli.sh' packages/backend`) with one create and one bad value for each implementation. Run them. Commit.
