# Section 5: actions on the phone

**Files**
- Modify: `packages/backend/src/ws/mobile-policy.ts`, `packages/mobile-core/src/{mobile-store,session-launch,index}.ts`, `packages/mobile/src/lib/{launch-retry,new-session-agents}.ts`, `packages/mobile/src/session/NewSessionSheet.tsx`, `packages/mobile/src/navigation/HomeSplit.tsx`
- Create: `packages/mobile/src/lib/workspace-actions.ts`, `workspace-actions.test.ts`
- Test: `mobile-policy.test.ts`, `mobile-store.test.ts`, `launch-retry.test.ts`, `new-session-agents.test.ts`

**Produces**
```ts
// mobile-store: [] until loaded, and when the backend refuses
actions: ActionDefinition[];
refreshActions(transport: SdkTransport): Promise<void>; // drops a late answer of an earlier machine
// workspace-actions.ts
type RunnableAction = ActionDefinition & { sessionType: SdkAgentType };
function workspaceActions(actions: ActionDefinition[], projectId: string, installed: SdkAgentType[]): RunnableAction[];
function actionLaunch(action: RunnableAction): Pick<LaunchRequest, "agentType" | "agentOptions" | "label" | "prompt">;
```
`LaunchRequest` and `LaunchSdkSessionParams` get optional `agentOptions`, `label` and `prompt`.

## Task 5.1: data

- [ ] Tests:
  - The policy allows `FLOW_ACTIONS_LIST` and still refuses `FLOW_ACTION_SAVE`, `FLOW_START` and `SCHEDULE_TRIGGER`.
  - The store loads actions on connect; a refusal leaves `[]` and doesn't fail the connection.
  - `workspaceActions` keeps standalone actions that are global or of this project and whose agent is installed and can do SDK, sorted by name; shell and Pi are out.
  - `actionLaunch` sends the action's name, prompt and options, with `remoteControl: false` for Antigravity, which chats refuse.
  - `launchIdFor` gives a new id for another action with the same agent.
- [ ] Implement. `MOBILE_PROTOCOL_VERSION` stays 1: with 2, this app would refuse every older backend, and the list is optional. Say so in a comment at the policy entry.
- [ ] Run, commit.

## Task 5.2: the sheet

- [ ] Tests: `partitionNewSessionAgents(installed, settings, hasActions)` returns `autoLaunchAgent: null` when there are actions. A failed action keeps its whole request and launch id, also when the list refreshes meanwhile. An answer that comes after a switch to another machine changes nothing.
- [ ] Before it takes the one-agent shortcut, `HomeSplit` awaits `refreshActions`, for at most 1 s. It takes the shortcut only when the list is known to be empty or the backend refused it; otherwise it opens the sheet.
- [ ] Implement. Under the agents, the sheet has an "Actions" label and one row per action: agent icon, name, one line of the prompt. A tap starts it at once and shows "Starting…" in that row; the rest is disabled meanwhile. A failure shows in the existing error card and "Try again" repeats that action with the same launch id. `refreshActions` runs when the sheet opens. No label when there are no actions.
- [ ] Check in the simulator against a sandbox backend, iPhone and iPad widths: start an action, see its chat open with the prompt sent; then lose the reply after the backend accepted the launch (cut the connection, same backend process), "Try again": still one chat. Shut the simulator down afterwards.
- [ ] Commit.
