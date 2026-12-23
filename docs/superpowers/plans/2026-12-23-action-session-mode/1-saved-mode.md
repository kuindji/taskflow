# Section 1: saved mode

**Files**
- Modify: `packages/shared/src/types/{agent,flow,schedule}.ts`
- Create: `packages/shared/src/utils/saved-session-mode.ts`, `saved-session-mode.test.ts`
- Modify: `packages/backend/src/services/{flow-store,schedule-launch}.ts`, `api/routes/{flow,schedule}-routes.ts`, `handlers/schedule.ts`, `services/taskflow-cli.sh`, `services/taskflow-cli-bin.ts`, `taskflow-cli-{action,schedule}-commands.md`
- Test: `packages/backend/src/services/__tests__/{flow-store,session-mode-resolution}.test.ts`, new `api/routes/__tests__/saved-session-mode-routes.test.ts`

**Produces**
```ts
// agent.ts
type SavedSessionMode = SessionMode | "default";
function isSavedSessionMode(value: unknown): value is SavedSessionMode;
// saved-session-mode.ts
interface SessionModeLaunch { mode?: SessionMode; useDefaultSessionMode?: true }
function savedModeLaunch(saved: SavedSessionMode | undefined, type: SessionType): SessionModeLaunch;
```
`ActionDefinition`, `ActionInline`, `Schedule`, `ScheduleCreatePayload` get `sessionMode?: SavedSessionMode`; `ScheduleUpdatePayload` gets `sessionMode?: SavedSessionMode | null`.

## Task 1.1: the helper

- [ ] Test, then implement:
```ts
expect(savedModeLaunch(undefined, "claude")).toEqual({ mode: "cli" });
expect(savedModeLaunch("cli", "claude")).toEqual({ mode: "cli" });
expect(savedModeLaunch("sdk", "claude")).toEqual({ mode: "sdk" });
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
  - `POST /api/schedules` without a mode stores `"default"`. `POST /api/flow-actions` without one leaves it absent: older clients save whole actions through it.
  - WS `SCHEDULE_CREATE`/`SCHEDULE_UPDATE` keep the field; `null` in an update removes it.
  - `assertValidFlowDefinition` rejects an inline step with an unknown `sessionMode`.
  - `POST /api/flow-actions/:id/run`: an SDK action gives a session with `mode: "sdk"`; an action without a mode gives CLI under an SDK machine default; `"default"` follows it.
- [ ] Implement. `ActionDefinitionPatch` includes `sessionMode`. The run route spreads `savedModeLaunch(action.sessionMode, action.sessionType)` into `createSession`. `ScheduleLaunch` gets `sessionMode: SavedSessionMode | undefined`, the action's when there is one, else the schedule's; section 3 uses it.
- [ ] Run the three test files. Commit.

## Task 1.3: taskflow-cli

- [ ] Add `--mode cli|sdk|default` to `action create`, `action update`, `schedule create`, `schedule update`, in both implementations. `action create` without it sends `"default"`, except for shell. Any other value prints `Error: --mode must be cli, sdk or default` and exits 1. Update the usage lines and the two docs.
- [ ] Extend the existing CLI script tests (`rg -l 'taskflow-cli.sh' packages/backend`) with one create and one bad value for each implementation. Run them. Commit.
