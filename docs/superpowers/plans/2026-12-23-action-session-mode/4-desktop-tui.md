# Section 4: desktop and TUI

**Files**
- Modify: `packages/ui/src/components/workspace/{AgentOptionsPanel,Workspace}.tsx`, `components/flows/{ActionEditor,InlineActionEditor,FlowEditor}.tsx`, `components/schedules/{ScheduleForm.tsx,schedule-helpers.ts}`, `components/shared/RunMenuItems.tsx`, `hooks/useRunMenu.ts`, `lib/run-menu.ts`, `packages/tui/src/sessions/{action-runner,controller}.ts`, `packages/tui/src/opentui/workspace.ts`, `packages/tui/src/editor/records.ts`
- Test: `AgentOptionsPanel.test.tsx`, `ScheduleForm.test.tsx`, `run-menu.test.ts`, `useRunMenu.routing.test.tsx`, `action-runner.test.ts`, `controller.test.ts`, `records.test.ts`, new `flows/ActionEditor.test.tsx`

**Consumes:** `SavedSessionMode`, `savedModeLaunch` (section 1).

**Produces**
```ts
// AgentOptionsPanel props: the saved choice. The per-launch showSessionMode stays as it is.
savedSessionMode?: { value: SavedSessionMode | undefined; onChange(value: SavedSessionMode): void };
// ResolvedActionLaunch, kind "agent": undefined lets the machine's default apply
mode: SessionMode | undefined;
cliFallback?: true;
```

## Task 4.1: choosing the mode

- [ ] Tests: with `savedSessionMode` the panel shows the same "Session Mode" select, an absent value shows as CLI, and Pi has none. The action editor and schedule form save the chosen mode, open an old item as unchanged with CLI selected, save new items as `"default"`, and drop the mode for shell and unsupported agents. Changing only the mode enables Save.
- [ ] Implement by reusing the panel's select, not a second one. The schedule form shows the select also for "Default agent", where there is no options panel: extract the select into `components/workspace/SessionModeSelect.tsx` and use it in both places. The schedule summary of a chosen action shows its mode.
- [ ] Run each UI test file by itself, from the repo root. Commit.

## Task 4.2: launching

- [ ] Tests: `resolveActionLaunch` gives `"cli"` for an action without a mode, `"sdk"` for SDK, `undefined` for `"default"`, and `"cli"` when an SDK action is started with Pi. Another agent or other options from the submenu keep the saved mode. In the TUI, through the real `SessionController`, the request has the same modes, and New Session still sends `"cli"`; a chat it starts is listed as `[sdk]` and isn't attached as a terminal.
- [ ] Implement: `Workspace.handleRunAction` and `useRunMenu.onRunAction` pass `launch.mode` and `launch.cliFallback`, and the session store's create sends both (test the WebSocket payload from both places); both "CLI flag configs" comments go. `SessionController.create` stops overwriting the mode; `workspace.ts` sends `"cli"` for New Session. Agent commands and `CommitDialog` keep `"cli"`.
- [ ] Run, commit.

## Task 4.3: the TUI's record editor

- [ ] Tests in `records.test.ts`: an action, an inline flow step and a schedule with `sessionMode: sdk` survive serialize and parse; an unknown value is refused with the list of values; a new record has `default`; an old record is shown and saved without the key.
- [ ] Implement in `parseActionDraft`, `parseInlineAction`, `parseScheduleDraft`, the serializers, the new-record templates and `schedulePayload`. Add `# sessionMode: cli, sdk, default` to `ENUM_COMMENTS`. Removing the key from a record that had a mode sends `"cli"`, because a missing field keeps the stored mode; a record that never had one is saved without it.
- [ ] Run, commit.
