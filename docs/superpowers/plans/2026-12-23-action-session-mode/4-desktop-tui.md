# Section 4: desktop and TUI

**Files**
- Modify: `packages/ui/src/components/workspace/{AgentOptionsPanel,Workspace}.tsx`, `components/flows/{ActionEditor,InlineActionEditor,FlowEditor}.tsx`, `components/schedules/{ScheduleForm.tsx,schedule-helpers.ts}`, `components/shared/RunMenuItems.tsx`, `hooks/useRunMenu.ts`, `lib/run-menu.ts`, `packages/tui/src/sessions/action-runner.ts`
- Test: `AgentOptionsPanel.test.tsx`, `ScheduleForm.test.tsx`, `run-menu.test.ts`, `useRunMenu.routing.test.tsx`, `action-runner.test.ts`, new `flows/ActionEditor.test.tsx`

**Consumes:** `SavedSessionMode`, `savedModeLaunch` (section 1).

**Produces**
```ts
// AgentOptionsPanel props: the saved choice. The per-launch showSessionMode stays as it is.
savedSessionMode?: { value: SavedSessionMode | undefined; onChange(value: SavedSessionMode): void };
// ResolvedActionLaunch, kind "agent": undefined lets the machine's default apply
mode: SessionMode | undefined;
// RunActionOverride
mode?: SessionMode;
```

## Task 4.1: choosing the mode

- [ ] Tests: with `savedSessionMode` the panel shows the same "Session Mode" select, an absent value shows as CLI, and Pi has none. The action editor and schedule form save the chosen mode, open an old item as unchanged with CLI selected, save new items as `"default"`, and drop the mode for shell and unsupported agents. Changing only the mode enables Save.
- [ ] Implement by reusing the panel's select, not a second one. The schedule form shows the select also for "Default agent", where there is no options panel: extract the select into `components/workspace/SessionModeSelect.tsx` and use it in both places. The schedule summary of a chosen action shows its mode.
- [ ] Run each UI test file by itself, from the repo root. Commit.

## Task 4.2: launching

- [ ] Tests: `resolveActionLaunch` gives `"cli"` for an action without a mode, `"sdk"` for SDK, `undefined` for `"default"`, `"cli"` when an SDK action is started with Pi, and the override's mode when one is given. `ActionRunner.run` sends the same modes; a chat it starts is listed as `[sdk]` and isn't attached as a terminal.
- [ ] Implement: `Workspace.handleRunAction` and `useRunMenu.onRunAction` pass `launch.mode`; both "CLI flag configs" comments go. The options submenu for an action passes `showSessionMode` and its mode through the override. Agent commands and `CommitDialog` keep `"cli"`.
- [ ] Run, commit.
