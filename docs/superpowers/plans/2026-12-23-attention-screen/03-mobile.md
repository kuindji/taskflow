# Section 3: iPhone and iPad

## Task 3.1: Store

**Files:**
- Modify: `packages/mobile-core/src/mobile-store.ts`, `packages/mobile/src/session/use-session-visit.ts`
- Test: `packages/mobile-core/src/mobile-store.test.ts`

**Produces:** `sessionOutcomes: Record<string, UnseenOutcome>` (was `Record<string, string>`) and a new `pendingSinceBySession: Record<string, string>`, kept exactly like `pendingKindBySession`: in `SessionSlices`, `initialState`, the event reducer, the list seeding and `SESSION_EXITED`. `useSessionVisit` reads `.id` and must not run again when only `at` changes.

- [ ] **Step 1: Failing tests:** a pending event sets the time, and one with count 0 or without `since` removes it; a status event stores `{ id, at }`, with `at: null` from an older backend; seeding reads `since` and `outcomeTimes`, a buffered event wins over the list, and a chat missing from a second load is gone from every map; `SESSION_EXITED` clears both.
- [ ] **Step 2:** `bun test packages/mobile-core/src/mobile-store.test.ts` → fails. **Step 3:** Implement. **Step 4:** Passes, with `bun run typecheck`.
- [ ] **Step 5:** Commit `feat(mobile): keep since when a chat waits`.

## Task 3.2: Rows

**Files:**
- Create: `packages/mobile/src/lib/attention-list.ts` + `.test.ts`, `packages/mobile/src/sidebar/useSidebarSections.ts`
- Modify: `packages/mobile/src/lib/sidebar-model.ts`, `packages/mobile/src/navigation/HomeSplit.tsx`, `packages/mobile/src/session/SessionScreen.tsx` (its CLI pill gets `attention: null`), and the pills and inputs built in `sidebar-model.test.ts` and other tests

**Produces:**

```ts
// sidebar-model.ts
interface PillModel { /** Why the chat waits on the owner; null when it doesn't, and for CLI. */ attention: Attention | null }
// attention-list.ts
export interface AttentionRow { sessionId: string; pill: PillModel; workspaceId: string; /** "Project / Task" or "Project". */ place: string; attention: Attention }
export function buildAttentionList(sections: readonly ProjectSection[]): AttentionRow[];
/** What the empty list says; null when a failed load is already reported above it. */
export function attentionPlaceholder(kind: ConnectionState["kind"], ready: boolean, loaded: boolean, failed: boolean): string | null;
export function attentionRowLabel(row: AttentionRow, now: Date): string; // VoiceOver
// useSidebarSections.ts
export function useSidebarSections(showArchivedProjects?: boolean): ProjectSection[];
```

`SidebarInput` gains `sessionOutcomes` and `pendingSinceBySession`. `useSidebarSections` is `HomeSplit`'s selectors and `useMemo` moved out; `HomeSplit` uses it too. Building from the sections gives the alert banners' rule for free: projects and top-level active tasks, no subtasks.

`attentionPlaceholder`: `unreachable`, and any kind other than `connecting` and `connected` → "Can't reach this machine."; `connected` and not ready → "Reconnecting…"; failed → null; not loaded → "Connecting…"; else "Nothing needs you right now."

- [ ] **Step 1: Failing tests:** a project chat and a task chat give the right `workspaceId` and `place`; a CLI session at `attention`, a subtask's chat and an interrupted chat give nothing; a waiting chat in a hidden project is listed; the order from the Global Constraints; each placeholder case; the VoiceOver label is "Fix login redirect, needs approval, Taskflow / Auth cleanup, 12m", without the last part when there is no time.
- [ ] **Step 2:** Run → fails. **Step 3:** Implement. **Step 4:** Passes, with `sidebar-model.test.ts`, `workspace-selection.test.ts` and `alert-detector.test.ts`.
- [ ] **Step 5:** Commit `feat(mobile): list the chats that need attention`.

## Task 3.3: Native tab: icon and badge

**Files:**
- Modify: `packages/mobile/modules/taskflow-tab-bar/ios/TaskflowTabBarModule.swift`, `TaskflowTabBarView.swift`, `packages/mobile/src/native/tab-bar.tsx`, `packages/mobile/src/navigation/HomeTabs.tsx`, `packages/mobile/src/lib/home-tabs.ts`, `scripts/sync-tab-icons.ts`
- Create: `icons/taskflow-tab-attention@{2,3}x.png`

Needs the `attention` entry in `PLUGIN_ICONS` from Task 2.3.

**Produces:** `HomeTab` gains `"attention"`, second in `TABS`. `NativeTabBar` and `HomeTabs` take an optional `badges?: Partial<Record<HomeTab, number>>`, and `NativeTabBar` takes `badgeColor` and `badgeTextColor`.

`badges` is a separate native prop (`[String: Int]`), not a field of `TaskflowTab`: a change of `tabs` rebuilds every item, which would drop the selection highlight on each new badge. The view sets `badgeValue` on the existing items in one `updateBadges()`, called when `badges` or a colour changes and at the end of `updateItems()`. 0 or missing → nil; above 99 → "99+". Colours are `theme.warning` and `pendingForeground(theme)`, which `PendingCountBadge` uses on it (export it from `AgentPill.tsx`).

`sync-tab-icons.ts` draws `attention` through `openPluginDrawings()` from `scripts/pen-icons/plugin-drawings.ts`, wrapped in the same `<svg>` as the pack's icons, because BearingKind has no such icon. Regenerating must leave the other three PNGs unchanged.

- [ ] **Step 1:** Change the script, run `bun scripts/sync-tab-icons.ts`; `git status` shows only the two new PNGs. Look at one: black strokes on transparent, the same weight as `projects`.
- [ ] **Step 2:** Swift and TypeScript changes; `bun run typecheck` passes.
- [ ] **Step 3:** Commit `feat(mobile): attention icon and badge in the tab bar`. The build is checked in 3.4.

## Task 3.4: Attention tab

**Files:**
- Create: `packages/mobile/src/attention/AttentionScreen.tsx`, `AttentionRow.tsx`, `packages/mobile/src/native/use-minute-clock.ts` (moved out of `limits/WeeklyLimitsCard.tsx`)
- Create: `packages/mobile/src/connection/ConnectionNotices.tsx` (the "Can't reach" and "Couldn't load everything" notices, moved out of `SidebarScreen`'s list header)
- Modify: `packages/mobile/src/navigation/RootNavigator.tsx`, `HomeSplit.tsx`, `ChatsRoute.tsx`, `workspace-target.ts` + `workspace-target.test.ts`, `packages/mobile/src/sidebar/SidebarScreen.tsx`

**Produces:**

```ts
interface WorkspaceTarget { /** The main tab stays as it is: a tap in the Attention tab, or a widening window. */ keepTab?: boolean }
/** Whether handling this target brings the Projects tab up. */
export function showsProjects(target: WorkspaceTarget): boolean; // not restored and not keepTab
function AttentionScreen(props: { rows: readonly AttentionRow[]; selected: boolean; onOpen: (row: AttentionRow) => void }): ReactElement;
```

`HomeRoute` calls `useSidebarSections()` and `buildAttentionList`, gives the count to `HomeTabs` as `badges={{ attention: rows.length }}`, and uses `showsProjects` in its `workspaceTarget` subscription. Opening a row:

- One pane: `openSession(navigation, sessionId)`. Home keeps its state, so Back returns to the Attention tab.
- Two panes: `workspaceTarget.post({ workspaceId, sessionId, requestId: null, reveal: true, keepTab: true })`. `HomeSplit` handles it as an alert tap: it selects the workspace and its tab in the pane.

Two changes to how targets are handled:

- A target that names a session and doesn't ask for `chats` closes a Chats panel that lies over the chat (`chatsMode === "over"`). Otherwise the chat stays covered, isn't counted as viewed, and its row stays. This helps alert taps too.
- `SessionRoute` and `ChatsRoute` post their widening hand-off with `keepTab: true`. The right tab is already selected then: the one the chat was opened from, or Projects after an alert tap.

The screen has the Limits screen's frame: `AmbientGlow`, `GradientEdgeHeader` with "Attention" and the machine name or "Reconnecting…", the measured header height as top padding, `useTabBarClearance()` at the bottom, `TAB_COLUMN` width. Get `ready` as the Limits tab does, from `isReady({ readyEpoch, socketUp })`, and `loaded` from the store's `initialLoaded`. Rows stay while the connection is down. `ConnectionNotices` stands above them, as in the sidebar, so a reload that failed after a reconnect is visible here with its "Try again". No pull to refresh: the list is live.

A row: `StatusDot`, agent icon, chat name on one line, `shortElapsed` at the right when there is a time; the place on the second line; the reason on the third, `theme.warning` and semibold unless it is "your turn", as in `SessionRow`. The row is one button with `attentionRowLabel`, at least 44 pt high. The minute clock runs only while the tab is selected and the app is in front.

- [ ] **Step 1: Failing test** in `workspace-target.test.ts`: `showsProjects` is true for an alert's target, false for `restored`, false for `keepTab`.
- [ ] **Step 2:** Run → fails. **Step 3:** Implement. **Step 4:** Passes, with `bun run typecheck`.
- [ ] **Step 5:** Build Debug for the simulator with a sandboxed backend and real waiting chats (`handoff.md`). iPhone: badge, rows, tap, Back lands on Attention, empty state. Then the same on iPad: the chat opens beside the list, the tab stays selected, a finished chat leaves the list, a badge change doesn't move the selection, four labels fit the narrowest sidebar. Also on iPad: with the Chats panel open over the chat, a row tap closes it and the finished row leaves; a chat opened from Attention in a narrow window keeps the Attention tab when the window widens. An alert tap while on Attention goes to Projects.
- [ ] **Step 6:** Commit `feat(mobile): attention tab`. Shut the simulator down and delete the build.
