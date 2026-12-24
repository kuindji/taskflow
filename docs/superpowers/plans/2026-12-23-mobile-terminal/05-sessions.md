# Section 5: interrupted, ended, new and closed sessions

### Task 5.1: Interrupted and ended sessions

**Files:**
- Create: `packages/mobile/src/terminal/SavedTerminal.tsx`
- Modify: `packages/mobile/src/lib/session-view.ts`, `packages/mobile/src/session/SessionScreen.tsx`, `packages/mobile/src/navigation/HomeSplit.tsx`, `packages/mobile/src/workspace/WorkspacePane.tsx`
- Test: `packages/mobile/src/lib/session-view.test.ts`, `packages/mobile/src/terminal/SavedTerminal.test.tsx`

**Interfaces — produces:** `SessionView` loses `"cli"` and gains `"terminal" | "saved-terminal"`. A CLI ref is `saved-terminal` when interrupted, `starting` when resuming, else `terminal`.

- [ ] **Step 1: Failing tests:**
  - The three states above.
  - The saved view asks for `SESSION_HISTORY` with `fit` once it knows its size, writes it with `reset`, and is read-only. Rotating asks again.
  - It reuses `TranscriptBar` for Resume and Close. Resume sends `SESSION_RESUME` with the view's `cols` and `rows` and `terminalColors`; its error shows in the bar.
  - `a terminal that ends stays on screen`: the ref leaves the task list after `SESSION_EXITED`, and the screen keeps the terminal with its exit line instead of `SessionGone`, until the owner leaves. The same when the list changes before `SESSION_EXITED` arrives. Opening the same id later shows `SessionGone`.
  - `the iPad keeps it too`: its pill disappears, `HomeSplit` doesn't move to another tab, and the pane keeps the same mounted screen until the owner picks a tab or task. Both event orders.
- [ ] **Step 2:** Implement, commit `feat(mobile): saved and ended terminals`.

### Task 5.2: New session

**Files:**
- Modify: `packages/mobile/src/session/NewSessionSheet.tsx`, `packages/mobile/src/lib/new-session-agents.ts`, `packages/mobile/src/lib/launch-retry.ts`, `packages/mobile/src/navigation/HomeSplit.tsx`, `packages/mobile-core/src/session-launch.ts`
- Test: `new-session-agents.test.ts`, `launch-retry.test.ts`, a new `packages/mobile/src/session/NewSessionSheet.test.tsx`

**Interfaces — produces:**

```ts
type LaunchTarget =
    | { kind: "chat"; agentType: SdkAgentType }
    | { kind: "terminal"; agentType: AgentType }
    | { kind: "shell" };
interface LaunchRequest { owner: { taskId: string } | { projectId: string }; target: LaunchTarget }
/** Replaces launchSdkSession; update its other callers. */
export function launchSession(transport: SdkTransport, params: LaunchRequest & { launchId: string; agentOptions?: AgentLaunchOptions; terminalColors?: ThemeColors }): Promise<string>;
```

Use the shared agent type that already covers all six agents; don't declare a new one.

- [ ] **Step 1: Failing tests:**
  - The sheet lists all installed agents and a Shell tile, in the desktop's toolbar order, then "More agents".
  - A Chat / Terminal switch shows for agents, on Chat at first. For an agent without SDK support it is on Terminal and Chat is disabled. For Shell it is hidden.
  - The button says "Start Claude session", "Start Claude terminal" or "Start shell".
  - On a machine without terminal support the sheet lists SDK agents only, without Shell and without the switch.
  - A retry of the same target reuses its launch id; another target gets a new one.
  - With one installed agent the sheet opens. `autoLaunchAgent`, the quick launch in `HomeSplit` and `initialFailure` are gone.
- [ ] **Step 2:** Implement. Terminals and shells are started with `terminalColors`, so an app that asks for them at once gets an answer. The new session opens in its screen as today. Commit `feat(mobile): start terminals and shells`.

### Task 5.3: Closed terminal chats

**Files:** Modify `packages/mobile/src/chats/ClosedChatList.tsx`, `packages/mobile/src/chats/restore-chat.ts`; test `restore-chat.test.ts`, a new `ClosedChatList.test.tsx`

- [ ] **Step 1: Failing tests:** a closed CLI chat restores on tap and can be deleted; one that isn't restorable says "Can't be restored" with its reason and can still be deleted; "Desktop only" appears nowhere. The restore request carries `terminalColors`. On a machine without terminal support, a closed CLI chat says "Update Taskflow on this machine to open terminals here." and has no actions. A restored one opens as a terminal.
- [ ] **Step 2:** Implement, run every mobile test file on its own and the typecheck, commit `feat(mobile): restore closed terminal chats`.
