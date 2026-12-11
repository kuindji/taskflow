# Section 2: Run Menu & Agent Options Flow

## Objective

Implement the clickable-row + agent-picker + inline-options-panel flow described in TSK-9:
`Run -> Actions -> [agent action: clickable for default run] -> [default agent + other agents, all clickable] -> [selected agent's options panel]`
And apply the same clickable-row + options-panel pattern to non-favorite agents in `AgentDropdownMenu`'s "More options" menu, with accurate machine (`backendId`) and project (`projectId`) routing and clean first-open loading behavior in sidebar context menus.

## Files

- Edit `packages/ui/src/lib/run-menu.ts`
- Edit `packages/ui/src/hooks/useRunMenu.ts`
- Edit `packages/ui/src/components/workspace/Workspace.tsx`
- Edit `packages/ui/src/components/workspace/WorkspacePane.tsx`
- Edit `packages/ui/src/components/workspace/TabBar.tsx`
- Create `packages/ui/src/components/shared/AgentOptionsSubItem.tsx`
- Edit `packages/ui/src/components/shared/RunMenuItems.tsx`
- Edit `packages/ui/src/components/workspace/AgentDropdownMenu.tsx`
- Create `packages/ui/src/components/shared/RunMenuItems.test.tsx`

## Detailed Design

### 1. Action override & launch helper (`packages/ui/src/lib/run-menu.ts`)

Add reusable types and helper:
```ts
interface RunActionOverride {
    agentType?: AgentType;
    agentOptions?: AgentLaunchOptions;
}

type ResolvedActionLaunch =
    | { kind: "shell"; command: string | undefined }
    | { kind: "agent"; agentType: AgentType; agentOptions: AgentLaunchOptions | undefined };
```
`resolveActionLaunch(action: ActionDefinition, override?: RunActionOverride): ResolvedActionLaunch`:
- If `action.sessionType === "shell"`: returns `{ kind: "shell", command: action.prompt ? `${action.prompt}\r` : undefined }`.
- Otherwise:
  - `agentType = override?.agentType ?? action.sessionType`
  - `agentOptions`:
    - If `override?.agentOptions !== undefined`: `override.agentOptions`
    - Else if `override?.agentType && override.agentType !== action.sessionType`: `undefined` (reset saved options from the original agent type)
    - Else: `action.agentOptions`
  - Returns `{ kind: "agent", agentType, agentOptions }`.

Update `RunMenuData`:
- Add `backendId?: string;`
- Add `projectId?: string;`
- Add `loading?: boolean;` (true while `useRunMenu` is fetching fresh `scripts` / `agentCommands` for a sidebar context menu)
Update `RunMenuCallbacks`:
- `onRunAction: (action: ActionDefinition, override?: RunActionOverride) => void;`

Update `canRunAction(action: ActionDefinition, online: boolean, agents?: AgentAvailability[]): boolean`:
- If `action.sessionType === "shell"`: `true`.
- If `!online`: `false`.
- If `agents && agents.length > 0`: `ALL_AGENT_TYPES.some((type) => isAgentAvailable(agents, type))`.
- Otherwise `true`.

### 2. Lazy loading & stale-gating in `useRunMenu.ts`

- Track `loading` state in `useRunMenu`:
  - When `enabled` becomes `true` (and `projectPath && backendId`), immediately set `loading = true` and clear/gate stale `scripts`/`agentCommands` (`emptyScripts`, `emptyAgentCommands`) until the in-flight `fetchMenuSources()` resolves (preventing stale removed scripts from appearing clickable during a reopen refresh).
  - When `enabled` becomes `false` or `(backendId, projectPath)` changes, reset `loading = false`.
  - Include `backendId`, `projectId`, and `loading` in `data: RunMenuData`.
  - Expose `loading` on `UseRunMenuResult` (or read `runMenu.data.loading`).
  - `TaskCard` and `ProjectGroup` render the `Run` submenu whenever `runMenu.hasItems || runMenu.loading`.
- Update `useRunMenu.onRunAction` to accept `override?: RunActionOverride` and delegate launch resolution to `resolveActionLaunch(action, override)`.

### 3. Routing `backendId`, `projectId`, and `override` through workspace toolbar

- `Workspace.tsx`: update `handleRunAction(action: ActionDefinition, override?: RunActionOverride)` to use `resolveActionLaunch(action, override)`.
- `WorkspacePane.tsx`, `TabBar.tsx`, `AgentDropdownMenu.tsx`: update `onRunAction` prop type to `(action: ActionDefinition, override?: RunActionOverride) => void`.
- `AgentDropdownMenu.tsx`:
  - Read `backendId = useWorkspaceBackend()` and `const { scope, project } = useActiveWorkspace()`.
  - Compute `optionsProjectId = scope === "master" ? undefined : project?.id` (in Master Workspace, primary backend with no project ID; in task/project workspace, that workspace's backend and project ID).
  - Pass `backendId: backendId ?? undefined` and `projectId: optionsProjectId` into BOTH:
    1. `runMenuData` (for `Run -> Actions -> [action] -> [agent] -> AgentOptionsPanel`)
    2. Every `AgentOptionsSubItem` in the `"More options"` menu!

### 4. Shared `AgentOptionsSubItem` (`packages/ui/src/components/shared/AgentOptionsSubItem.tsx`)

Reused by `RunMenuItems` and `AgentDropdownMenu`:
- Props: `agentType`, `available`, `online`, `badge?`, `contextLabel?`, `backendId?`, `projectId?`, `initialOptions?`, `components`, `onRunDefault`, `onRunWithOptions`.
- When `!available || !online`: renders disabled `<Item disabled>` with agent icon, `AGENT_DISPLAY_NAMES[agentType]`, and right-aligned `"not installed"` or `"offline"`.
- When enabled: renders `<Sub>`:
  - `<SubTrigger onActivate={onRunDefault}>`: agent icon + `AGENT_DISPLAY_NAMES[agentType]` + optional right-aligned `badge`.
  - `<SubContent interactive className="w-[380px] max-w-[calc(100vw-2rem)] p-3">`:
    Renders `<AgentOptionsPanel key={agentType} backendId={backendId} projectId={projectId} agentType={agentType} value={initialOptions} onRun={(options) => { onRunWithOptions(options); closeMenu(); }} />`.

### 5. `RunMenuItems.tsx`

- Export updated `MenuComponents` (`SubTrigger` includes `onActivate?: () => void`, `SubContent` includes `interactive?: boolean`).
- Clean up redundant `mr-2` on icons (menu items already have `gap-2`).
- When `data.loading` is true:
  - If no static items (`flows`, `standaloneActions`) exist yet, render a disabled `<Item disabled>` showing `"Loading..."`.
  - If static items exist alongside pending script/command fetch, show static items immediately and omit stale `package.json`/`.claude` until loaded (or show a subtle disabled `"Loading scripts..."` row at the top while `data.loading` is true).
- For `data.standaloneActions`:
  - `Actions` trigger disabled when `!data.standaloneActions.some((a) => canRunAction(a, data.online, data.agents))`.
  - For each action `a`:
    - Shell action (`a.sessionType === "shell"`): plain `<Item key={a.id} onSelect={() => callbacks.onRunAction(a)}>` with terminal icon, `a.name`, and right-aligned `shell`.
    - Agent action (`defaultAgent = a.sessionType`):
      - `defaultAvailable = isAgentAvailable(data.agents, defaultAgent)`
      - `actionEnabled = canRunAction(a, data.online, data.agents)`
      - `<Sub key={a.id}>`
        - `<SubTrigger disabled={!actionEnabled} onActivate={data.online && defaultAvailable ? () => callbacks.onRunAction(a) : undefined}>`
          Default agent icon + `a.name` + right-aligned `AGENT_DISPLAY_NAMES[defaultAgent]`.
        - `<SubContent>`:
          - Default agent `<AgentOptionsSubItem>` with `badge="default"`, `backendId={data.backendId}`, `projectId={data.projectId}`, `initialOptions={a.agentOptions}`, `onRunDefault={() => callbacks.onRunAction(a)}`, `onRunWithOptions={(options) => callbacks.onRunAction(a, { agentType: defaultAgent, agentOptions: options })}`.
          - `<Separator />`
          - Other agents (`ALL_AGENT_TYPES.filter((t) => t !== defaultAgent)`): each `<AgentOptionsSubItem>` with `backendId={data.backendId}`, `projectId={data.projectId}`, `onRunDefault={() => callbacks.onRunAction(a, { agentType: otherAgent })}`, `onRunWithOptions={(options) => callbacks.onRunAction(a, { agentType: otherAgent, agentOptions: options })}`.

## Verification

Write `packages/ui/src/components/shared/RunMenuItems.test.tsx`:
- Clicking an agent action row runs `onRunAction(action)` with no override and closes the menu.
- Opening an agent action submenu lists the default agent (badged `"default"`) followed by all other agents.
- Clicking another agent runs `onRunAction(action, { agentType: "codex" })` and closes the menu.
- Opening an agent's options submenu mounts `AgentOptionsPanel` with `backendId`, `projectId`, and `value` (for default agent: `action.agentOptions`; for another agent: `undefined`), and clicking `Run` calls `onRunAction(action, { agentType, agentOptions })` and closes the menu.
- Keyboard-only flow: navigate to an agent, press `ArrowRight` to open Pi options, edit the `Tools` input, tab to `Run`, press `Enter` -> launches with edited options and closes the menu.
- Shell actions render as plain clickable items and remain runnable offline.
- Loading state displays cleanly on first open when scripts/commands are pending.
