# Handoff: Mobile App BearingKind Redesign

Index: `../2026-12-21-mobile-bearingkind-redesign.md`
Spec: `../../specs/2026-12-21-mobile-bearingkind-redesign-design.md`

## Status

| # | Section | Status |
|---|---|---|
| – | Visual Previews (v1 + v2 owner-approved) | done 2026-12-21 |
| – | Spec & Plan | done 2026-12-21 |
| – | Plan Review (`gpt-6.2-sol`) | done 2026-12-21: R1–R4 (all verified findings folded; 0 blockers remaining) |
| 1 | Rubik fonts, tokens & Pen icons | done 2026-12-21 |
| 2 | Glass chrome, gradient headers & TaskTray dropdown | done 2026-12-21 |
| 3 | Sidebar & iPad two-pane workspace | done 2026-12-21 |
| 4 | Chat, capsule composer & modal sheets | done 2026-12-21 |
| 5 | Connection, archive, edge states & on-device verify | done 2026-12-21 (Codex diff review R1–R5 APPROVE; physical iPad Pro + live iOS 27 simulator verified) |

## Critical Session-to-Session Facts

- **Branch:** `task/mobile-companion-app-plan` (work directly on this branch; no new branches/worktrees without approval).
- **Worktree `bun install` quirk:** `packages/ui/package.json` references `@kuindji/pen-icons` via a `file:` path that resolves to `.worktrees/@kuindji/pen-icons/dist-pack/pen-icons.tgz`. Before running `bun install` (Section 2), create `ln -s /Users/kuindji/Projects/@kuindji /Users/kuindji/Projects/taskflow/.worktrees/@kuindji`, install, then remove the symlink.
- **UI tests isolation:** run UI test files from repo root one file at a time (`bun test packages/mobile/src/session/ChatFeed.test.tsx`, `bun test packages/mobile/src/session/html-render/HtmlRender.test.tsx`) because `mock.module` leaks across files.
- **Rubik & `StrongRenderer.m`:** Static `.ttf` PostScript names are `Rubik-Regular`, `Rubik-Medium`, `Rubik-SemiBold`, `Rubik-Bold` (verified via TTF `name` table and `UIAppFonts` in prebuilt `Info.plist`). `FONT_SANS`, `FONT_CODE`, and `FONT_CODE_BOLD` live in `packages/mobile/src/theme/fonts.ts` and are re-exported from `ThemeProvider.tsx` to keep `react/only-export-components` at 0 warnings. Omit `fontWeight` on RN `<Text>` when specifying a named cut; in `markdown-style.ts`, pass `strong: { fontFamily: FONT_SANS.semibold, fontWeight: "normal" }` so `StrongRenderer.m` skips synthetic bold override. Full native dev client rebuild is deferred to Section 2 after adding `expo-glass-effect`.
- **PenIcon on RN 0.88:** Use `parse` + `SvgAst` with a module-level AST cache, preserving root `<svg viewBox="0 0 24 24">` in a dedicated mobile transform (`svgMobile`). Never pass `transform: undefined` on `View` styles. Put `agentPenIconName` in plain `.ts` (`pen-icon-names.ts`) for `react-refresh`.
- **Dropdowns inside `NewTaskSheet`:** Never nest a React Native `<Modal>` inside `NewTaskSheet`'s `pageSheet` `<Modal>`. Use `<DropdownHost>` inside the sheet root `View` (outside `ScrollView`), dismiss keyboard + settle before measuring host-relative coords.
- **Floating headers & flex-flow bottom docks:** `NavBar` stays in-flow by default (`floating = false`) until each screen opts in; in `SessionConversation`, mount `<BottomGradientSkirt />` once above the entire bottom banner-and-dock stack (`error`/`actionError`/`reconnecting` banners + `Composer` or `TranscriptBar`) inside `KeyboardAvoider` (`ChatFeed` uses `paddingBottom: BOTTOM_SKIRT_HEIGHT + 12` and `"Jump to latest"` at `bottom: BOTTOM_SKIRT_HEIGHT + 10`). Pass `topInset` + `topInsetReady` into `ChatFeed` so one-shot alert focus waits for header measurement; gate `SidebarScreen`'s `revealRequest` scroll on `headerHeight > 0` with `viewPosition: 0, viewOffset: headerHeight + 8`; keep `TranscriptLoadFailed` pinned above `SessionConversation` with `topInset` clearance; keep `UnreachableNotice`/`loadErrorStrip` at full opacity (using `destructiveTintForeground`) in `SidebarScreen`'s `ListHeaderComponent` (dim cached rows only); apply the measured floating-header padding contract to `ArchivedScreen` (items, retry strip, empty state) and `LicensesScreen`'s search bar (`paddingTop: headerHeight + 8`).
- **`Button` backward compatibility:** Keep `"default"` as an alias for `"surface"` in Section 2 so `ApprovalCard.tsx` stays type-safe until Section 4.
- **Native dev client rebuild:** Use `bun --cwd packages/mobile run ios:device -- --udid <device-id>` (e.g. `00008130-001E1D611ABA001C`) or `bun --cwd packages/mobile run ios:sim` (not `ios-build.ts`).
- **Exact `44 pt` sidebar rail:** project chevron column `0..44` (folded `StatusDot` sits inside this leading column so project name stays at `44 pt`), task cards `32 + 12 = 44 pt`, `ExpandedWorkspace` owns zero horizontal padding (`TaskCard` gives `32 + 12 = 44 pt`, `ProjectRow` gives `0 + 44 = 44 pt`).
- **Zero card borders:** No left-side colored rails and no borders on any content/media/attention/composer/HTML cards.

- **Section 2 primitives ready for Sections 3–5:**
  - `expo-glass-effect@58.0.6` installed (`licenses.json` regenerated; `ExpoGlassEffect` autolinked cleanly in `Podfile.lock` and `ExpoModulesProvider.swift` via `APP_VARIANT=development bunx expo prebuild --platform ios --no-install` + `pod install`).
  - `GlassSurface.tsx` (`GlassSurface`, `GlassIconButton`, `GlassPillGroup`) + `glass-surface-model.ts` (`isLiquidGlassRuntimeAvailable`, `createReduceTransparencyTracker`, `resolveGlassFallback`, `useGlassState`, `GlassPillGroupContext`). `GlassIconButton` auto-detects `GlassPillGroup` so child buttons never nest a second `GlassView`.
  - `Chrome.tsx` (`BOTTOM_SKIRT_HEIGHT = 28`, `GradientEdgeHeader`, `BottomGradientSkirt`, `AmbientGlow`).
  - Upgraded `NavBar.tsx` (in-flow `floating = false` default, `floating`, `topSafeArea`, `subtitle`, `onMeasuredHeight`), `Button.tsx` (borderless full-pill `default`/`surface`/`primary`/`secondary`/`subtle`/`success`/`danger`/`ghost`, `size?: "md" | "sm"`, optional `icon`), `Field.tsx` (borderless `14 pt` `theme.secondary`), and new `ListSection.tsx` (borderless `18 pt` `theme.card` with hairline dividers and optional `title`/`footer`).
  - Sheet-hosted TaskTray dropdown: `packages/mobile/src/lib/dropdown-placement.ts` (`computeDropdownPlacement`, `toHostRelativeRect`) + `packages/mobile/src/ui/dropdown-context.ts` + `packages/mobile/src/ui/Dropdown.tsx` (`DropdownHost`, `Dropdown`).
  - Note: in React Native 0.88 types, use `StyleSheet.absoluteFill` (not `absoluteFillObject`) and `ComponentRef<typeof View>` (not `View`) for view refs.
  - Full native dev client rebuild (`bun --cwd packages/mobile run ios:device`) remains ready for on-device visual verification once Sections 3–5 screens are wired.

- **Section 3 sidebar & iPad split ready for Section 4:**
  - `projectGitBadgeMode(git)` added to `packages/mobile/src/lib/sidebar-model.ts` (tested across all 4 modes: `hidden`, `behind`, `diff`, `combined`).
  - `ProjectRow`, `TaskCard`, `ExpandedWorkspace`, `SessionRow`, `AgentPill`, `GitBadge`, `FailedWorktreeRecoveryBox`, and `SidebarScreen` migrated to Rubik `AppText`, `PenIcon`, `SIDEBAR_RAIL` (`44 pt` rail with non-overlapping chevron hit area and tucked folded dot), `GradientEdgeHeader`, `GlassPillGroup`, `AmbientGlow`, and `ListSection`.
  - `HomeSplit` drops `top` from `SafeAreaView` `edges` (`["left", "right"]`); `WorkspacePane` wraps `WorkspaceHeader` + optional `FailedWorktreeRecoveryBox` + `TabBar` in `GradientEdgeHeader` and passes `topInset` / `topInsetReady` to `SessionScreen` (and empty state).
  - `SessionScreen` + `ChatFeed` + `CliSessionCard` + `StartingView` + `SessionGone` already implement the measured `topInset` / `topInsetReady` contract (including `TranscriptLoadFailed` pinned above `SessionConversation` with `paddingTop: topInset` and `topInset={0}` / `topInsetReady={true}` forwarded while the banner is visible, plus `ChatFeed.test.tsx` coverage). Section 4's `SessionRoute` floating `NavBar` can pass `topInset={headerHeight}` and `topInsetReady={headerHeight > 0}` directly into `SessionScreen`.
  - Unused legacy icon wrappers `PlusIcon`, `MachinesIcon`, and `BranchIcon` were removed from `packages/mobile/src/ui/Icons.tsx`; remaining `ChevronIcon`, `SlidersIcon`, `PaperclipIcon`, and `ExpandIcon` are still used by Section 4 components and can be retired once Section 4 migrates them to `PenIcon`.

- **Section 4 chat, capsule composer & modal sheets ready for Section 5:**
  - `RootNavigator.tsx` (`SessionRoute`) uses `SafeAreaView edges={["left", "right"]}` with floating `NavBar` (`onMeasuredHeight` -> `topInset` / `topInsetReady`) and status/Pen-icon/agent/workspace subtitle (no middle dots).
  - `SessionScreen.tsx` wraps the in-flow bottom banner-and-dock stack (`error`/`actionError`/`reconnecting` banners + `Composer` or read-only `footer`) with a single `<BottomGradientSkirt />` at its top boundary, keeping `TranscriptLoadFailed` pinned above `SessionConversation` with `topInset` clearance.
  - `ChatFeed.tsx` uses `paddingBottom: BOTTOM_SKIRT_HEIGHT + 12` (`40 pt`) and a borderless frosted `"Jump to latest"` pill (`GlassSurface` + `AppText weight="semibold"`) at `bottom: BOTTOM_SKIRT_HEIGHT + 10` (`38 pt`); `ChatFeed.test.tsx` verifies `topInsetReady` gating and skirt bottom padding.
  - `UserTurn`, `AssistantText`, `markdown-style.ts` (`FONT_SANS.regular` body, `FONT_SANS.semibold` + `fontWeight: ""` on `h1`–`h4` to clear `DEFAULT_HEADING_FONT_WEIGHT`, and `strong: { fontFamily: FONT_SANS.semibold, fontWeight: "normal" }` matching `StrongRenderer.m`), `CodeBlock`, `WorkGroup` (with `counts` on `"work"` `FeedRow` + `sameWorkRow` + color-coded category chips), `WorkItemRow`, `CommandOutput`, `ApprovalCard`, `ApprovalScope`, `QuestionCard`, `PlanCard`, `HtmlRenderRow`, `ChatAudio`, `ChatVideo`, `MediaUnavailable`, and `ComposerAttachments` are all borderless with Rubik typography and Pen icons.
  - `Composer.tsx` is a borderless flex-flow capsule (`999` single-line / `22` multiline or attachments) with running whisper (`StatusDot` + `"Working…"`/`"Stopping…"`), Pen settings/Plan pill, Pen `photo-add`, borderless `Stop`/`Force stop` pill (`PenIcon name="stop"`), and `36 × 36` circular Send button (`PenIcon name="arrow" turn="up"`).
  - Shared `packages/mobile/src/ui/SheetChrome.tsx` (`SheetHeader`, `SheetFooter`) backs `NewTaskSheet.tsx` (sheet-scoped `DropdownHost` + Project/Agent TaskTray frosted `Dropdown`s, `ListSection` worktree row, borderless tinted status/failure cards), `NewSessionSheet.tsx` (borderless workspace banner + 2-column agent tiles + full-pill CTA), and `SessionOptionsSheet.tsx` (`ListSection` models + full-pill Effort/Permissions chips).
  - `packages/mobile/src/ui/Icons.tsx` has been retired completely (0 callers remaining); Section 5 should use `PenIcon` directly everywhere.
  - Remaining Section 5 borders in `packages/mobile/src/session/`: `TranscriptView.tsx` (`borderTopWidth` on `TranscriptBar`) and `media/AudioSheet.tsx` (`borderTopWidth` on modal sheet). Also `ButtonVariant` `"default"` alias in `Button.tsx` now has zero callers and can be removed in Section 5 if desired.

- **Section 5 code deliverables complete (ready for Codex diff review & physical device verification):**
  - Added `GlassPillButton` to `packages/mobile/src/ui/GlassSurface.tsx` (tested in `GlassSurface.test.tsx`), removed unused `ButtonVariant` `"default"` from `Button.tsx`, and removed unused `LINE_HEIGHT`, `TYPE.large`, and `TYPE.title` from `type.ts`.
  - Migrated `MachinesScreen`, `PairScreen`, `LicensesScreen` / `LicenseScreen`, and `ArchivedScreen` to `SafeAreaView edges={["left", "right"]}`, `<AmbientGlow />`, floating `<NavBar onMeasuredHeight={...} />`, measured `paddingTop: headerHeight + 8` / `scrollIndicatorInsets` / `RefreshControl progressViewOffset`, `ListSection` / borderless `18 pt` cards, Rubik `AppText`, and Pen icons.
  - Migrated `CliSessionCard`, `TranscriptView` (`TranscriptBar` + `TranscriptLoadFailed`), `UnreachableNotice`, `CenterState`, `RevokedScreen`, `IncompatibleScreen`, `StartingView`, `SessionGone`, `AlertBanner` (borderless frosted `GlassSurface` pill with pulsing `StatusDot`), `HtmlRenderScreen` (in-flow `NavBar` + `GlassPillButton` `"Close"`), and `AudioSheet` (borderless `24 pt` sheet using `SheetHeader`).
  - Verified zero diff from `gen-licenses.ts`, `sync-pen-icons.ts --target mobile --check`, all `src/lib` tests (441 pass), `GlassSurface.test.tsx` (7 pass), `PenIcon.test.tsx` (4 pass), `ChatFeed.test.tsx` (3 pass), `HtmlRender.test.tsx` (15 pass), `typecheck`, and `lint` (0 warnings, 0 errors).

- **Codex diff review (`gpt-6.2-sol`, R1–R5 -> APPROVE) & device verification complete:**
  - Fixed all verified diff-review findings (`8bc50419`, `29c365e7`, `fa00b4b9`, `755aedb4`): stable `DropdownHost` callbacks (fixing immediate-close on open), rAF-tracked keyboard-hide & in-flight cancellation on resize/disable/unmount, VoiceOver modal scoping + post-commit `Pressable` focus restoration via `AccessibilityInfo.sendAccessibilityEvent`, contrast-checked `secondaryMutedForeground`/`cardMutedForeground`/`glassFallbackMutedForeground`/`dropdownForeground`/`dropdownMutedForeground` & matched Reduce Transparency `resolveGlassFallback` palettes (including `GlassPillButton` held state and pressed dropdown row highlights), landscape horizontal safe-area inner wrappers on all 6 floating-`NavBar` screens, non-overlapping `>= 44 pt` tap targets in `ProjectRow` and `Composer`, borderless `blockquote` & `AlertBanner`, and unused export/token cleanup.
  - Built and installed standalone Release `com.bearingkind.taskflow.dev` (`755aedb4`) on physical iPad Pro (`00008112-001615A90CA3C01E`) and visually verified `Machines`, `Open source licenses`, `Pair a machine`, and the unreachable sidebar state via `agent-device`.
  - Visually verified live connected screens on `TF iPad 12.9` (iOS 27.0) paired against a local dev backend: two-pane split sidebar with unified `44 pt` rail, git diff badges, `shell` agent pills, `WorkspacePane` header/tabs/`CliSessionCard`, `FailedWorktreeRecoveryBox`, `NewTaskSheet` with live TaskTray Liquid Glass **Project** & **Agent** dropdowns opening/selecting, `NewSessionSheet`, and `ArchivedScreen`.
  - Cleaned up all temporary simulator/device build caches (`packages/mobile/ios/`), seeded demo projects/tasks, and temporary screenshots.

## Next Session Start

All 5 sections, Codex diff reviews (R1–R5 APPROVE), and on-device/simulator visual checks are complete on `task/mobile-companion-app-plan`. Ready for final owner review / TestFlight upload when desired.
