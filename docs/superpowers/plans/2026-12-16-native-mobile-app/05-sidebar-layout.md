# Section 5: Sidebar and layout

**Goal:** The home screen is Taskflow's sidebar: project rows that are workspaces, task cards with a git badge and agent pills, one expanded at a time on the iPhone. On the iPad, and in any regular-width window, a second pane shows the selected workspace with its header and tab bar. New task, the archived list and failed-worktree recovery work from here.

**Spec:** "Look and layout" (all of it), "Sidebar actions". **Visual reference:** `previews/claude/` (open `index.html` through a local server; `app.js` holds the exact status and label rules, `styles.css` the sizes).

## Files

- **Modify in `packages/mobile-core/src/`:**
  - `mobile-store.ts`: add `changeStats` and `pendingKindBySession`. Extend `mobile-store.test.ts`.
- **Create in `packages/mobile/src/lib/`** (pure, `bun test`):
  - `sidebar-model.ts` and `.test.ts`: store state → the rows the sidebar draws
  - `workspace-selection.ts` and `.test.ts`: expanded / selected workspace and the active tab per workspace
  - `layout.ts` and `.test.ts`
- **Create in `packages/mobile/src/sidebar/`:**
  - `SidebarScreen.tsx`: large title (machine label, tap → `MachinesScreen`), connection line, `+` (New task), pull to refresh, the list
  - `ProjectRow.tsx`, `TaskCard.tsx`, `AgentPill.tsx`, `StatusDot.tsx`, `GitBadge.tsx`
  - `ExpandedWorkspace.tsx`, `SessionRow.tsx`
  - `NewTaskSheet.tsx`, `ArchivedScreen.tsx`
- **Create in `packages/mobile/src/workspace/`:** `WorkspacePane.tsx`, `WorkspaceHeader.tsx`, `TabBar.tsx`.
- **Create:** `packages/mobile/src/navigation/RootNavigator.tsx` (native stack: Sidebar, Session, Machines, Pair, Archived; on regular width, Sidebar becomes the two-pane `HomeSplit`), `packages/mobile/src/navigation/HomeSplit.tsx`.
- **Create:** `packages/mobile/src/native/polyfills.ts`, imported first in `index.ts`: if `globalThis.crypto?.randomUUID` is missing, set it from `expo-crypto` `randomUUID`. `newLaunchId()` relies on it. Add `expo-crypto` with `bunx expo install`.
- **Create:** `packages/mobile/scripts/dev-seed.ts`.
- **Session view placeholder:** the Session route renders the session's label until Section 6 replaces it.

## Interfaces

- **Consumes:**
  - `useMobileStore`, `createTaskLaunchFlow`, `TaskLaunchFlowState` (Section 1)
  - `getWorktreeState`, `getFailedWorktreeRecovery`, `sortTasksByCreatedAtDesc`, `SdkPendingAttentionKind` from `@taskflow/shared` (Section 2 for the last). Export the `FailedWorktreeRecovery` interface from `utils/worktree-state.ts`; the model returns it.
  - `useTheme`, `MobileTheme`, `FONT_CODE` (Section 3); `useConnection` (Section 4)
- **Produces:**

```ts
// mobile-core: added to MobileStoreState
changeStats: Record<string, ChangeStats | null>;                 // keyed by ChangeStatsEvent.targetId (project id or task id)
pendingKindBySession: Record<string, SdkPendingAttentionKind>;   // from SDK_PENDING_REQUESTS_CHANGED.kind and the list reply's kinds

// lib/sidebar-model.ts
export type PillStatus = SessionStatus | "idle";                 // "idle" = no status known (exited status removed, or never reported)
export interface PillModel {
    sessionId: string; type: SessionRef["type"]; label: string;
    mode: "sdk" | "cli"; state: "live" | "interrupted" | "resuming";
    status: PillStatus; pending: number; pendingKind: SdkPendingAttentionKind | null;
}
export interface GitBadgeModel { failed: boolean; branch: string | null; behind: number; additions: number; deletions: number }
export interface WorkspaceModel {
    id: string;                    // task id, or "project:<projectId>" for the project workspace
    kind: "project" | "task";
    projectId: string; taskId: string | null;
    title: string; description: string;
    git: GitBadgeModel | null;     // null: no worktree and no stats (task) / no stats yet (project)
    recovery: FailedWorktreeRecovery | null;   // tasks only; from getFailedWorktreeRecovery(task, tasks, archivedTasks)
    pills: PillModel[];
    pinnedSeparatorBefore: boolean;
}
export interface ProjectSection {
    projectId: string; name: string; branch: string | null; taskCount: number;
    aggregate: PillStatus;         // attention > working > initializing > idle, over project and task pills
    workspace: WorkspaceModel;     // the project workspace
    tasks: WorkspaceModel[];
}
export function buildSidebar(input: Pick<MobileStoreState,
    "projects" | "tasks" | "archivedTasks" | "changeStats" | "sessionStatuses" | "pendingCountsBySession" | "pendingKindBySession">): ProjectSection[];
export function buildArchivedList(archivedTasks: readonly Task[], projects: readonly Project[]): { projectName: string; task: Task }[]; // top-level only, sorted like the sidebar
export function sessionRowLabel(pill: PillModel): { text: string; tone: "warning" | "muted" };
export const PROJECT_WORKSPACE_PREFIX = "project:";

// lib/workspace-selection.ts
export interface WorkspaceSelection {
    expandedId: string | null;                 // iPhone accordion
    selectedId: string | null;                 // two-pane right side
    activeTabByWorkspace: Record<string, string>;
    foldedProjects: string[];
}
export type SelectionAction =
    | { type: "toggle-expand"; workspaceId: string }
    | { type: "select"; workspaceId: string }
    | { type: "select-tab"; workspaceId: string; sessionId: string }
    | { type: "toggle-fold"; projectId: string }
    | { type: "prune"; sections: ProjectSection[] };   // drop ids that no longer exist
export function reduceSelection(state: WorkspaceSelection, action: SelectionAction): WorkspaceSelection;
export function activeTabFor(state: WorkspaceSelection, workspace: WorkspaceModel): string | null; // stored tab if still present, else the first pill needing attention, else the first pill

// lib/layout.ts
export const REGULAR_WIDTH_MIN = 700;
export function isRegularWidth(windowWidth: number): boolean;
```

## Rules the model follows

These come from the desktop and the approved preview. Tests pin each one.

- **Which tasks:** active tasks only (`status === "active"`), without subtasks (`parentId` set). Order them with `sortTasksByCreatedAtDesc`, the backend's own order: the store folds live updates in by appending or replacing, so its array drifts until the next snapshot. `pinnedSeparatorBefore` is true on the first unpinned task that follows a pinned one, as in desktop `ProjectGroup`.
- **Pills:** one per `SessionRef`, in `sessions` order, for every type including `shell` and `editor`. `mode` is `"cli"` when `SessionRef.mode` is absent. `state` defaults to `"live"`. `status` comes from `sessionStatuses`, else `"idle"`. An `interrupted` session's status is `"idle"`, whatever the map says.
- **Pending:** `pending` and `pendingKind` apply to SDK pills only.
- **Recovery:** `recovery` is `getFailedWorktreeRecovery(task, tasks, archivedTasks)`. That covers a failed root and a disabled root whose active or archived subtask still has a failed worktree. The subtask itself is never shown.
- **Git badge:**
  - A task whose own worktree failed (`getWorktreeState(task.worktree) === "failed"`) gets `{ failed: true }`.
  - Otherwise the numbers come from `changeStats[task.id]`. The branch is `task.worktree.branch ?? stats.branch`.
  - A task without a worktree and without stats has no badge.
  - The project workspace uses `changeStats[projectId]`.
- **`sessionRowLabel`:**
  - CLI → `terminal` (muted)
  - `working` → `working`; `initializing` → `starting`; interrupted → `interrupted` (all muted)
  - `attention` with `pendingKind`: `approval` → `needs approval`, `question` → `has a question`, `plan` → `plan ready` (warning)
  - `attention` without a pending request → `your turn` (muted)
  - `idle` → `idle` (muted)

## Tasks

### Task 1: Store additions

- [ ] **Step 1: Extend `mobile-store.test.ts`.**
  - A `GIT_CHANGE_STATS` event `{ targetId: "t1", stats }` sets `changeStats.t1`. A later one with `stats: null` keeps the key with `null`.
  - `SDK_PENDING_REQUESTS_CHANGED` `{ sessionId: "s1", count: 1, kind: "plan" }` sets `pendingKindBySession.s1 = "plan"`. Then `{ count: 0 }` removes it.
  - The `SDK_PENDING_REQUESTS_LIST` reply's `kinds` seed the map on load. Events buffered during load replay on top, as the counts do today.
  - `SESSION_EXITED` removes the session's kind.
  - `reset()` empties both maps.
  - A `loadInitialData` whose `PROJECT_LIST` fails sets `loadError` and resolves; a second `loadInitialData` that succeeds clears `loadError` and fills `projects`.
  - `loadArchivedTasks` resolves `true` on success and `false` when its request fails (it still records the error as today).
- [ ] **Step 2:** Run `bun test packages/mobile-core/src/mobile-store.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** in `mobile-store.ts`, next to the existing session-status handling. `GIT_CHANGE_STATS` is already in the mobile broadcast set and the change tracker sends current stats on connect, so no backend change is needed.
- [ ] **Step 4:** Run the test. Expected: PASS.
- [ ] **Step 5: Commit:** `feat(mobile-core): keep git change stats and pending kinds in the store`.

### Task 2: Sidebar model, selection and layout

- [ ] **Step 1: Write the tests.**
  - `sidebar-model.test.ts`, with fixtures for two projects and five tasks:
    - A subtask and an archived task don't appear.
    - Backend order is kept.
    - The separator sits before the first unpinned task after pinned ones, and nowhere else.
    - The project workspace has id `"project:p1"`, the project's sessions as pills and `changeStats.p1` as git.
    - A CLI session with status `attention` gives a pill `{ mode: "cli", status: "attention", pending: 0, pendingKind: null }`.
    - An SDK session with count 2 and kind `question` gives `pending: 2, pendingKind: "question"`.
    - An `interrupted` SDK session with a stale `working` status gives `status: "idle"`.
    - A failed worktree gives `git: { failed: true, … }` and `recovery.kind === "root-failed"`.
    - A disabled root whose **archived** subtask has a failed worktree gives `recovery.kind === "subtask-cleanup"`, no failed badge, and no subtask row.
    - A task created by a live `TASK_CREATED` event after a snapshot lands where `sortTasksByCreatedAtDesc` puts it, and so does a task that was just pinned.
    - `buildArchivedList` drops archived subtasks.
    - After recovery for an archived subtask: with the reloaded archived list (the subtask's worktree now disabled), `recovery` is `null`.
    - A task with `{ behind: 3, additions: 12, deletions: 4 }` stats on branch `tsk-11` gives those numbers.
    - `aggregate` is `attention` if any pill is, then `working`, then `initializing`, else `idle`.
    - `sessionRowLabel` gives every case in **Rules**.
  - `workspace-selection.test.ts`:
    - `toggle-expand` on A, then on B, leaves only B expanded. Toggling B again leaves none.
    - `select` doesn't change `expandedId`.
    - `select-tab` is remembered per workspace.
    - `activeTabFor` falls back to the first `attention` pill when the stored tab's session is gone, else to the first pill, else `null`.
    - `prune` clears `expandedId` / `selectedId` for a workspace that disappeared (a task was archived on the desktop).
  - `layout.test.ts`: 699 → false, 700 → true.
- [ ] **Step 2:** Run `bun test packages/mobile/src/lib`. Expected: FAIL.
- [ ] **Step 3: Implement** the three modules with the signatures above.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5: Commit:** `feat(mobile): sidebar model, workspace selection and layout breakpoint`.

### Task 3: Sidebar and workspace UI

- [ ] **Step 1: Seed script.** `scripts/dev-seed.ts --port-file <file> --repos-dir <dir>` connects as the local principal, as `dev-pair.ts` does, then:
  - creates two scratch git repos under `<repos-dir>` and adds them as projects (`project:list` first, because a repeat `project:add` fails)
  - creates five tasks: one pinned, one with a worktree, one with a worktree that fails to set up, and one with a subtask
  - for the failing worktree, adds the task while the scratch repo has no commit yet (`git worktree add` fails on an unborn `HEAD`); if that setup succeeds anyway, check the branch out in a second worktree first, so `git worktree add` refuses it
  - starts one `shell` session in a task, for a CLI pill
- [ ] **Step 2: Build the components to the preview.** Each one follows its desktop source from the spec's table.
  - **`StatusDot`:** 8 pt.
    - `success` for working.
    - `warning` pulsing for attention, `mutedForeground` pulsing for initializing, and a `border` ring for idle.
    - The pulse is a `Animated` opacity loop, which `AccessibilityInfo.isReduceMotionEnabled` turns off.
  - **`AgentPill`:** a 1 pt `border` outline and radius 5. Inside: the dot, the lowercase type, an `SDK` tag on SDK pills, and the pending count on a `warning` fill. The accessibility label is "<type>, <sessionRowLabel>".
  - **`GitBadge`:**
    - a branch glyph, `↓<behind>` in `info`, `+<additions>` in `success`, `-<deletions>` in `destructive`, all in `FONT_CODE`
    - `setup failed` in `destructive` when failed
  - **`ProjectRow`:**
    - The chevron sits in a 28 pt column at the left edge, with `hitSlop` so its tap area is 44 pt; it toggles the fold.
    - Then the name, `(<branch>)` in `FONT_CODE`, the task count, the git badge and the project pills. The aggregate dot shows when folded.
    - Tapping anywhere else on the row opens the project workspace: it expands on the iPhone, and selects it on two panes.
  - **`TaskCard`:**
    - The title, one description line, then one row with the git badge and the pills.
    - The left edge lines up with the project name (32 pt from the screen edge).
    - `selected` background when it's the expanded or selected workspace.
  - **`ExpandedWorkspace`:**
    - The full branch (`Main checkout on <branch>` for projects) and `<n> behind main`.
    - One `SessionRow` per pill: dot, type, label, `sessionRowLabel`, chevron. Tapping a row pushes Session.
    - "No agents yet." when there are none. A `New session` button, which opens Section 6's sheet; until then a stub.
    - When `recovery` is set, show "Worktree setup failed." with the error from `recovery.error` in `FONT_CODE` and a "Use the main checkout" button. It sends `TASK_DISABLE_FAILED_WORKTREE` with `recovery.rootTaskId`, upserts the returned task, then reloads archived tasks: when the failure belonged to an archived subtask, the backend rewrites that record on disk but broadcasts only active tasks, as the PWA's `WorkspaceScreen` (~line 181) handled. The button disables while the request runs, and a rejection shows inline.
    - **Archived data:** opening a task workspace (expand or select) calls the provider's `ensureArchivedLoaded()`. It loads archived tasks until one load succeeds (Section 4's archive loader), so `recovery` can see archived subtasks, including after a reconnect.
  - **`WorkspacePane`** (two panes):
    - `WorkspaceHeader`: title, then a branch chip with the git numbers.
    - `TabBar`: horizontal and scrollable. One tab per pill: dot, type, `SDK`/`CLI` tag, pending count, then `+`. The active tab comes from `activeTabFor`.
    - The body shows the active session's view (the Section 6 placeholder for now).
    - A failed worktree shows the same recovery block as `ExpandedWorkspace`, above the tab bar.
  - **`SidebarScreen`:**
    - The large title is the machine label, and tapping it opens Machines. The connection line under it reads "Connected" or "Reconnecting…" from `useConnection`, with `UnreachableNotice` when unreachable.
    - The list uses `@legendapp/list` with sections flattened to rows.
    - Pull to refresh calls `refreshTasks`, and `loadArchivedTasks` when Archived is open. When `loadError` is set it calls the full `loadInitialData(transport)` instead.
    - `loadError` shows as a strip under the connection line ("Couldn't load everything from <machine>." with the error and "Try again", which runs the full `loadInitialData`), as the PWA's home screen did.
    - An "Archived" row sits at the end and pushes `ArchivedScreen`: read-only cards from `buildArchivedList`, no actions. Opening it always calls `loadArchivedTasks`.
    - Empty state: "No projects on <machine> yet. Add one on the Mac."
- [ ] **Step 3: `NewTaskSheet`.** It's a page sheet and uses `createTaskLaunchFlow`, with:
  - project picker, defaulting to the expanded or selected workspace's project
  - title
  - description
  - a "Worktree" switch
  - agent: `getInstalledSdkAgents(agents)` plus "No agent"

  The flow's states drive the sheet's footer. In `create-failed` the footer reads "Couldn't confirm the task was created." with "Try again" → `retryCreate()`, and the inputs lock until it settles. Otherwise use the PWA's copy (read it at `git show eac4827b:packages/mobile/src/components/NewTaskSheet.tsx`). `onOpened(taskId, sessionId)` expands or selects the new task, and opens the session when there is one. Closing the sheet calls `cancel()`.
- [ ] **Step 4: Wire `RootNavigator` and `HomeSplit`.** `useWindowDimensions().width` through `isRegularWidth` picks the stack or the split. Sidebar width in the split: 360 pt. Rotating the iPad, or entering Split View, keeps the selection.
- [ ] **Step 5: Verify on a simulator** (iPhone 17 Pro, then iPad Pro 13", one at a time).
  - Seed a sandbox with `dev-seed.ts` and pair it with `dev-pair.ts`, then use `agent-device`.
  - Check, comparing against the preview screenshots:
    - pills, badges, the separator and alignment
    - one expanded at a time
    - the project workspace opens from its name, and the chevron only folds
    - the shell pill shows `terminal`
    - the failed task shows recovery, and "Use the main checkout" clears it
    - New task with a worktree reaches the expanded new task
    - on the iPad, the split, the header and the tab switching
  - Switch the desktop theme to Gruvbox, then Nordic, and take one screenshot each.
  - Save the screenshots under `reviews/s5/`, then shut the simulator down.
- [ ] **Step 6:** Run `bun run typecheck` and `bun run lint`. Expected: pass.
- [ ] **Step 7: Commit:** `feat(mobile): sidebar, task cards, agent pills and the iPad workspace`.

## Done when

- Tasks 1–3 are committed.
- The simulator checks pass.
- The handoff names the sandbox ports, the seed script's flags, and any preview detail that was dropped and why.
