# Section 3: Mobile tabs

**Before starting:** `HomeSplit.tsx`, `RootNavigator.tsx`, `SidebarScreen.tsx` and `pen-icons.generated.ts` had another session's uncommitted changes on 2026-12-22 (the sidebar menu, quick session launch). This section builds on them. Run `git status`; if they are still uncommitted, stop and ask the owner. Don't commit them as part of this work.

Delivers the bar with **Projects** and **Settings**. Section 4 adds **Limits**, so no build ever shows an empty tab.

## Task 3.1: Native tab bar

**Files:**
- Create: `packages/mobile/modules/taskflow-tab-bar/expo-module.config.json`, `.../ios/{TaskflowTabBar.podspec,TaskflowTabBarModule.swift,TaskflowTabBarView.swift}`, `.../ios/icons/taskflow-tab-{projects,limits,settings}@{2x,3x}.png`, `packages/mobile/src/native/tab-bar.tsx`, `scripts/sync-tab-icons.ts`

**Produces:**

```ts
type HomeTab = "projects" | "limits" | "settings";
interface NativeTabBarProps extends ViewProps {
    tabs: readonly { id: HomeTab; label: string }[];
    selectedTab: HomeTab;
    tint: string;
    dark: boolean;
    onSelect: (tab: HomeTab) => void;
}
function NativeTabBar(props: NativeTabBarProps): ReactElement;
```

Port `apps/mobile/modules/t3-native-controls/ios/T3SidebarTabBarView.swift`. Keep: `traitOverrides.horizontalSizeClass = .compact`, `itemPositioning = .fill`, the size-invalidating safe-area override, `overrideUserInterfaceStyle`, and `hitTest` passing touches outside the bar through. Drop: the compose button, the button-row measuring, SF Symbols. Add item titles. If JS sets a tab that is already selected, nothing is emitted.

Geometry: the host is 128 pt high, pinned to the left, right and bottom edges of its column, inside a `box-none` wrapper; the `UITabBar` sizes itself and is pinned to the host's bottom. UIKit alone applies the bottom safe area to the bar; JS uses `insets.bottom` only for scroll clearance. The native `hitTest` returns only the bar's own views, so touches beside or above it reach the content.

Icons: Pen drawings `tasktray/folder`, `tasktray/gauge` and root `settings` from BearingKind. `scripts/sync-tab-icons.ts` runs `rsvg-convert` at 56 and 84 px and writes the PNGs; they ship in the pod's resource bundle and load as template images. Follow `taskflow-media-viewer` for the podspec and module.

- [ ] **Step 1:** Add the module, icons and wrapper.
- [ ] **Step 2:** Build Debug for one iPhone simulator with the bar rendered on a scratch screen. Expected: both items visible, a tap reports its id once, touches above and beside the bar reach the content, VoiceOver names each tab and says which is selected. Remove the scratch screen.
- [ ] **Step 3:** Commit `feat(mobile): native tab bar view`.

## Task 3.2: Tab shell

**Files:**
- Create: `packages/mobile/src/navigation/HomeTabs.tsx`, `packages/mobile/src/lib/home-tabs.ts` + `.test.ts`
- Modify: `packages/mobile/src/ui/Chrome.tsx` (`BottomEdgeFade`), `packages/mobile/src/navigation/{HomeSplit,RootNavigator}.tsx`

**Produces:**

```ts
function homeChrome(kind: ConnectionState["kind"]): "blank" | "pair" | "tabs";
/** Bottom space content needs to scroll clear of the bar. */
function useTabBarClearance(): number; // insets.bottom + 62; adjust once from the simulator
function HomeTabs(props: {
    selected: HomeTab;
    onSelect: (tab: HomeTab) => void;
    screens: Partial<Record<HomeTab, ReactNode>>;
}): ReactElement;
```

- `HomeRoute` owns `selected` (starts at `projects`), so it survives a width change and state changes on the same machine. The navigator is already keyed on `resetKey`, so a machine switch starts on Projects.
- `HomeSplit` hosts the tabs in every paired state, so Settings and Limits stay mounted while one machine connects, drops and reconnects. (A retry that ends incompatible again resets the navigator to Projects, as today; Retry sits on that tab, so this is accepted.) New props: `renderSide: (projects: ReactElement) => ReactElement`, whose result goes where the sidebar is now at both widths, and `problem: ReactElement | null`. With a problem, it replaces the sidebar inside Projects, and the pane area on a regular width is an empty background. The pane and its state stay in `HomeSplit`, outside the tabs, so a tab change never touches them.
- The sidebar resize handle overlaps the column's last 10 pt. End it above the bar (`bottom` = clearance), so it can't take taps meant for Settings.
- `HomeTabs` keeps every screen mounted, each absolute-filled. Inactive ones use `opacity: 0`, `pointerEvents="none"` and `accessibilityElementsHidden`. Not `display: "none"`: it collapses the list and loses the scroll position.
- States: `starting` → blank; `no-machines` → `PairScreen` without tabs; everything else → `HomeSplit`, where `revoked` and `incompatible` pass their screen as `problem` with `onSwitch` selecting Settings.
- A post to `workspaceTarget` (an alert tap) selects Projects.
- `BottomEdgeFade`: the background colour behind the bar, with the existing `BottomGradientSkirt` above it, `pointerEvents="none"`, under the bar. Keep the solid part low enough that content still shows through the glass; settle the height in the simulator.

- [ ] **Step 1: Failing tests** for `homeChrome`: one assertion per `ConnectionState` kind.
- [ ] **Step 2:** Implement; tests pass.

## Task 3.3: Settings screen and Projects header

**Files:**
- Create: `packages/mobile/src/settings/SettingsScreen.tsx`, `packages/mobile/src/settings/MachinesSection.tsx`
- Delete: `packages/mobile/src/connection/MachinesScreen.tsx`
- Modify: `RootNavigator.tsx` and `types.ts` (drop the `Machines` route), `packages/mobile/src/sidebar/SidebarScreen.tsx`

**Produces:** `SettingsScreen({ onPair, onSwitched, onLicenses })`.

- `MachinesSection` is the list from `MachinesScreen`: switch, Edit/Done, Remove with its three alerts, "Pair a machine". Copy stays word for word. Switching to the current machine also calls `onSwitched`, which selects Projects.
- `SettingsScreen`: `GradientEdgeHeader` with a "Settings" title in the sidebar's title style and the Edit button, then Machines, then About (licenses). Content is at most 600 pt wide, starts below the measured header height (also the scroll-indicator inset, as `MachinesScreen` does), and ends at `useTabBarClearance()`.
- `SidebarScreen`: remove the `monitor` button and the `GlassPillGroup`, leaving the existing `GlassMenuButton` ("More actions": New task, Archived tasks, archived projects) on its own with its icon, options and handler unchanged; the machine name's label becomes "Open settings" and selects Settings; the list's bottom padding becomes the clearance plus `SPACING.xl`.
- Pair, licenses and archived screens still open on the root stack.

- [ ] **Step 1:** Implement. `grep -rn "Machines\"" packages/mobile/src` finds no route use.
- [ ] **Step 2:** `bun run typecheck`, `bun run lint`, `bun test packages/mobile/src/lib` pass.
- [ ] **Step 3: Simulator, iPhone then iPad.**
  - iPhone: both tabs; the menu still opens New task and Archived tasks; the list scrolls clear of the bar and fades under it; opening a chat covers the bar; Back returns to the same tab and scroll position.
  - iPad landscape: the bar is at the bottom of the sidebar column and follows a column resize; type a draft in the chat, switch tabs twice, the draft and chat scroll position are unchanged; narrowing in Split View keeps the selected tab.
  - iPad at the narrowest column: Settings is tappable across its whole width, and the column still resizes by its handle.
  - Connection dropped and restored while Settings is open: it keeps its scroll position.
- [ ] **Step 4:** Shut the simulators down. Commit `feat(mobile): main tabs with projects and settings`, update the handoff.
