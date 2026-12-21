# Section 3: Desktop-Faithful Sidebar & iPad Two-Pane Workspace

## Goal

Redesign the Overview sidebar and iPad two-pane shell with desktop Taskflow parity, tight vertical rhythm, colored agent pills, explicit 4-state project git badges, the exact `44 pt` non-overlapping alignment rail across project names, task titles, and expanded workspace bodies, and a measured `topInset` contract for the iPad floating workspace header.

## Deliverables

### 1. Exact `44 pt` Alignment Rail & Tight Vertical Rhythm
Use `SIDEBAR_RAIL` (`tokens.ts`) across all sidebar rows so every name and expanded body sits on `x = 44 pt` with non-overlapping touch targets:
- **`ProjectRow.tsx`**:
  - Outer card (`marginLeft: 0`, `marginRight: 10`, `borderRadius: 16`; `backgroundColor: theme.selected` when expanded/selected).
  - Leading chevron column (`width: 44`, `minHeight: 36`, vertical `hitSlop: 4`): keeps a full non-overlapping `44 × 44 pt` touch target for fold/unfold while placing the project name at **`x = 44 pt`**.
  - **Folded status dot placement:** when `folded && hasAnyPills`, render the `7 pt` `StatusDot` inside the leading `44 pt` column (positioned at the trailing edge of the chevron slot, right of the chevron icon) rather than inline before the project name — keeping the project name pinned at **`x = 44 pt`** whether folded or unfolded!
  - Row content: `AppText weight="semibold"` (`14.5 pt`) project name, muted `FONT_CODE` (`11.5 pt`) `({branch})` directly beside the name, and right-aligned `GitBadge` (only when visible stats exist; drop the visible task count text while keeping task count in `projectAccessibilityLabel`).
  - Keep project-level `AgentPill`s rendered cleanly in a wrapped row indented at `paddingLeft: 44` when the project has project-level sessions.
  - **Expanded project body:** when expanded on iPhone, wrap `<ExpandedWorkspace>` in `<View style={{ paddingLeft: 44, paddingRight: 12 }}>` so the expanded project content aligns dead-flush with the project name at `x = 44 pt`.
- **`TaskCard.tsx`**:
  - Outer card (`marginLeft: 32`, `marginRight: 10`, `marginBottom: 2`, `borderRadius: 14` collapsed / `18` expanded; `paddingLeft: 12`, `paddingRight: 12`, `paddingTop: 6`, `paddingBottom: 7`). `32 + 12 = 44 pt` exact left edge for task title, description, pills, and expanded body.
  - Unselected tasks sit borderless on the canvas; active/expanded task fills with `theme.selected`.
  - Title in `Rubik-Medium` (`14.5 pt`, `lineHeight: 19`), description in `Rubik-Regular` (`12 pt`, `theme.mutedForeground`, `marginTop: 1`), pill row (`marginTop: 5`, `gap: 5`).
- **`ExpandedWorkspace.tsx` & `SessionRow.tsx`**:
  - **Remove** `ExpandedWorkspace`'s own `paddingHorizontal: 8` and `branchRow`'s `paddingHorizontal: 4` so each parent (`TaskCard` at `32 + 12 = 44 pt`, `ProjectRow` at `0 + 44 = 44 pt`) has sole ownership of the horizontal rail.
  - Top hairline divider (`mixColors(theme.accent, theme.selected, 0.2)`), mono branch line with `PenIcon name="git-branch"` (`12 pt`), borderless `SessionRow` cards (`borderRadius: 13`, `minHeight: 42`, `backgroundColor: mixColors(theme.card, theme.background, 0.86)`), and full-pill primary `Button` (`size="sm"`, `icon="plus"`, `label="New session"`).
  - Each `SessionRow` renders `StatusDot`, `PenIcon` (`agentPenIconName(pill.type)` at `14 pt`), `Rubik-SemiBold` agent type, truncated label, semantic status (`theme.warning` or muted), and trailing `PenIcon name="chevron"` (`12 pt`).

### 2. Desktop-Colored `AgentPill.tsx` & 4-State `GitBadge.tsx`
- **`AgentPill.tsx`**:
  - Use the contrast-verified `MobileTheme` tokens from Section 1 (`agentClaudeFill/Text/Border`, `agentCodexFill/Text/Border`, `agentShellFill/Text/Border`).
  - Full-pill `borderRadius: 999`, `height: 21`, `paddingHorizontal: 8`, `StatusDot`, lowercase `Rubik-Medium` type (`11.5 pt`), compact `SDK` chip (`Rubik-Bold`, `8.5 pt`), and solid `PendingCountBadge`.
- **`GitBadge.tsx` & `sidebar-model.test.ts`**:
  - Support `variant?: "task" | "project"` (default `"task"`).
  - For `variant="project"`, handle all 4 states explicitly matching desktop `ProjectGroup.tsx`:
    1. **Clean** (`!failed && behind === 0 && additions === 0 && deletions === 0`): return `null` (never render an empty pill; branch stays on `section.branch` and `workspace.git`).
    2. **Behind-only** (`behind > 0 && additions === 0 && deletions === 0`): borderless `theme.behindPillFill` pill with `theme.behindPillText` `↓{behind}`.
    3. **Diff-only** (`behind === 0 && hasDiff`): borderless `theme.gitBadgeFill` pill with `theme.gitAddText` `+{additions}` and `theme.gitDelText` `-{deletions}`.
    4. **Combined** (`behind > 0 && hasDiff`): single borderless `theme.gitBadgeFill` pill showing `↓{behind}` (`theme.gitBehindText`, contrast-verified on `gitBadgeFill`) alongside `+{additions}` (`theme.gitAddText`) and `-{deletions}` (`theme.gitDelText`).
  - For `variant="task"`, keep the `PenIcon name="git-branch"` icon in the borderless `theme.gitBadgeFill` pill (using `theme.gitBehindText` / `theme.gitAddText` / `theme.gitDelText`, or `theme.destructiveTint` + `"setup failed"` when `failed`).
  - Add pure helper `projectGitBadgeMode(git)` and test all 4 cases in `packages/mobile/src/lib/sidebar-model.test.ts`.
- **`FailedWorktreeRecoveryBox.tsx`**:
  - Borderless `18 pt` card (`theme.destructiveTint`), `PenIcon name="warning"` kicker, borderless mono error well, and full-pill `Button` (`variant="subtle"`).

### 3. `SidebarScreen.tsx` Floating Gradient Header & Ambient Glow
- Mount `<AmbientGlow />` behind the sidebar list.
- Render `<GradientEdgeHeader onMeasuredHeight={setHeaderHeight}>`:
  - Left: tappable machine switcher (`Rubik-SemiBold`, `23 pt`, trailing `PenIcon name="chevron" turn="down"`) + live connection line (`StatusDot` + `"Connected"` / `"Reconnecting…"` / `"Can't reach this machine"`).
  - Right: `<GlassPillGroup>` with `GlassIconButton` (`plus`, `theme.accent`) and `GlassIconButton` (`monitor`, `theme.foreground`).
- Apply measured `headerHeight` to `LegendList` `contentContainerStyle.paddingTop`, `scrollIndicatorInsets.top`, and `RefreshControl` `progressViewOffset`.
- Gate the `revealRequest` `scrollToIndex` effect on `headerHeight > 0` and call `scrollToIndex({ index, animated: true, viewPosition: 0, viewOffset: headerHeight + 8 })` so revealed tasks/projects always land cleanly below the floating gradient header even in short viewports.
- Move `UnreachableNotice` and `loadErrorStrip` into `LegendList`'s `ListHeaderComponent` (instead of rendering them as unpadded siblings above the list) so they sit cleanly below the floating gradient header. Remove `isUnreachable && styles.offline` from the outer `listWrap` container and apply `opacity: 0.45` only to cached data rows inside `renderItem` so `UnreachableNotice` and `loadErrorStrip` remain at full opacity; use `theme.destructiveTintForeground` for `loadErrorStrip`'s error message text (replacing `mutedForeground` on `destructiveTint`) so contrast stays `>= 4.5:1` across all 17 themes.
- Render the bottom `Archived tasks` row inside a BearingKind `ListSection` (`PenIcon name="archive"`, `"Archived tasks"`, `PenIcon name="chevron"`).

### 4. iPad Two-Pane Shell & Measured `topInset` Contract (`HomeSplit`, `WorkspacePane`, `WorkspaceHeader`, `TabBar`, `SessionScreen`, `ChatFeed`)
- In `HomeSplit.tsx`: remove `top` from `SafeAreaView` `edges` (keeping `["left", "right"]`) so `GradientEdgeHeader` in both the sidebar and `WorkspacePane` owns the top safe area cleanly without double-insetting. Keep `360 pt` sidebar with subtle right divider.
- Add explicit `topInset?: number` (default `0`) and `topInsetReady?: boolean` (default `true`) props to `SessionScreen`, forwarding them to `ChatFeed` (`contentContainerStyle.paddingTop`, `scrollIndicatorInsets.top`, and readiness-gated request-scroll `viewOffset`), `CliSessionCard`, `StartingView`, and `SessionGone` right in Section 3 so the iPad floating header never overlaps any pane state and never consumes one-shot alert focus before header measurement (preserving `SessionRoute`'s compact-to-regular handoff in `RootNavigator.tsx`). When `transcriptFailed` is true in `SessionScreen`, keep `TranscriptLoadFailed` pinned directly above `SessionConversation` (so Retry stays visible even on a long scroll-to-bottom cached transcript) with `paddingTop: topInset` on its wrapper, and pass `topInset={0}` / `topInsetReady={true}` to `SessionConversation` while the banner occupies the top clearance.
- In `WorkspacePane.tsx`:
  - Wrap `WorkspaceHeader` + `TabBar` inside `<GradientEdgeHeader onMeasuredHeight={setPaneHeaderHeight}>` (handles the ~88–104 pt two-row header + safe area dynamically; pass `topInset={paneHeaderHeight}` and `topInsetReady={paneHeaderHeight > 0}`).
  - When `workspace.recovery` is present, place `FailedWorktreeRecoveryBox` cleanly below `paneHeaderHeight` (or include it in the measured top stack so `SessionScreen` receives the full clearance).
  - **`WorkspaceHeader.tsx`**: `Rubik-SemiBold` (`19 pt`) title, borderless mono branch pill (`PenIcon name="git-branch"` + branch + diff stats), right-aligned muted project name.
  - **`TabBar.tsx`**: borderless full-pill tabs (`height: 36`, `borderRadius: 999`; active `theme.card`, inactive transparent) with `StatusDot`, `PenIcon` (`agentPenIconName`), agent type, `SDK`/`CLI` chip, `PendingCountBadge`, and trailing `34 × 34` `GlassIconButton` (`plus`, `theme.accent`).

## Verification

- Verify `44 pt` rail arithmetic across `ProjectRow` (folded + unfolded + expanded), `TaskCard`, and `ExpandedWorkspace`, plus non-overlapping chevron vs workspace hit areas.
- `bun test packages/mobile/src/lib/sidebar-model.test.ts` covers all 4 project git badge cases.
- Run `bun test` (UI tests one file at a time), `bun --cwd packages/mobile run typecheck`, and `bun run lint` (0 warnings).
