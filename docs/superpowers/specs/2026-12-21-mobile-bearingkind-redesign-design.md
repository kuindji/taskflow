# Mobile App BearingKind Visual Redesign

## Intent

Redesign the native iOS Taskflow app (`packages/mobile`, iPhone and iPad) so it mirrors desktop Taskflow's sidebar density and hierarchy while sharing the visual craft of BearingKind's other mobile apps (Journal, Baby Sleep Tracker, TaskTray): Rubik typography, hand-drawn Pen icons, gradient-edge floating headers with frosted glass actions, borderless tinted cards, and TaskTray-style custom frosted dropdowns.

## Approved Visual Decisions (Owner, 2026-12-21)

1. **Desktop sidebar parity:**
   - Project rows show Pen `chevron`, project name, muted `(branch)`, and right-aligned git stats (`↓N`, `+add -del`, or combined `↓N +add -del`) when non-empty — dropping the right-hand task count text (retained in VoiceOver accessibility labels) and never rendering an empty pill for a clean checkout. Project-level agent pills stay visible under the project row.
   - Unselected task cards sit borderless on the canvas; the active/expanded task or project takes the theme's `selected` (`accent` at 15%) surface at `18 pt` radius.
   - Tighter vertical rhythm across project rows and task cards so 10–15 active tasks scan quickly without excessive scrolling.
   - **Unified `44 pt` vertical alignment rail (non-overlapping touch targets):** project chevron column owns `0..44 pt` (with the folded status dot tucked inside that leading column so the project name never shifts when folded); task cards use `marginLeft: 32` + `paddingLeft: 12` (`= 44 pt`); and `ExpandedWorkspace` owns zero horizontal padding itself so `TaskCard` (`32 + 12 = 44 pt`) and `ProjectRow` (`0 + 44 = 44 pt`) align every expanded task and expanded project cleanly along the exact same `44 pt` rail as project and task names.
   - **Desktop agent pill colors:** `claude` uses warning/amber tint + text, `codex` (and other non-shell SDK agents) uses success/green tint + text, `shell` uses info/blue tint + text, with compact `SDK` chip and solid warning pending-request count.
2. **BearingKind styling tokens:**
   - **Typography:** bundled `Rubik` static cuts (`Rubik-Regular`, `Rubik-Medium`, `Rubik-SemiBold`, `Rubik-Bold`, OFL-1.1) for all UI text; `JetBrainsMono-Regular` / `JetBrainsMono-Bold` reserved for branches, git counts, commands, file paths, and code blocks. Omit `fontWeight` on React Native `Text` when using a named PostScript cut so iOS CoreText never falls back to system font; in `react-native-enriched-markdown`, set `strong: { fontFamily: FONT_SANS.semibold, fontWeight: "normal" }` (matching `StrongRenderer.m`'s `useNormalWeight` path) so named static cuts resolve without synthetic bold override.
   - **Spacing & radii:** `4 / 8 / 16 / 24 / 32 pt` spacing scale; `8 pt` compact tags, `18 pt` cards and grouped `ListSection` surfaces, `24 pt` modal sheets and QR viewfinder, `999 pt` full-pill buttons, chips, badges, glass header controls, and composer capsule; `44 pt` minimum tap target.
   - **Borderless cards everywhere:** no thick left-side colored rails and no borders on any content cards (Approval, Question, Plan, Worktree Failed, Offline Notice, User Bubble, Work Group, Code Block, Option Rows, Archived Cards, Alert Banner, Composer Capsule, Inline HTML Render Card, Chat Audio, Chat Video, Media Unavailable, Attachment Thumbnails). Hierarchy comes from soft semantic surface fills, spacing, and typography.
   - **Gradient-edge headers & bottom docks:** transparent floating top headers over a multi-stop `react-native-svg` canvas gradient scrim, with floating frosted glass circular/pill buttons (`expo-glass-effect` `GlassView` on iOS 26+ when Reduce Transparency is off, with a matte translucent fallback on iOS 18–25 and Reduce Transparency). Bottom docks (`Composer`, sheet CTA footers, `TranscriptBar`) stay in normal keyboard-adjusted flex layout and paint an upward `28 pt` `pointerEvents="none"` gradient skirt above the dock so content fades softly without breaking `KeyboardAvoider` or `LegendList` scroll-to-end.
   - **Subtle ambient glow:** gentle theme-accent radial glow at the bottom corner of the sidebar and top-level canvases matching desktop Taskflow's window feel.
3. **Pen icons everywhere:**
   - Sync mobile's 26-icon Pen set from BearingKind's shared Pen source (`~/Projects/BearingKind/main/assets/baby-sleep-tracker/icons/`) into `packages/mobile/src/ui/pen-icons.generated.ts` via `scripts/sync-pen-icons.ts --target mobile`, using a dedicated mobile transform that preserves root `<svg viewBox="0 0 24 24">`, `currentColor`, and internal clip/mask IDs.
   - Render with `react-native-svg`'s `parse` + `SvgAst` and a module-level AST cache (matching BearingKind's `packages/ui/src/styling/pen-icon.tsx`), omitting the `transform` key when `turn` is undefined to avoid RN 0.88's `processTransform` crash.
   - Replace every view-drawn shape in `packages/mobile/src/ui/Icons.tsx` and text-glyph controls (`×`, `↻` in `ComposerAttachments.tsx`, `↑` in `Composer.tsx`, `✓` / `›` in `MachinesScreen.tsx` & `SessionOptionsSheet.tsx`) with Pen icons.
4. **TaskTray custom frosted dropdowns in New Task sheet:**
   - Replace the Project and Agent chip lists in `NewTaskSheet.tsx` with anchored frosted-glass dropdown triggers + a sheet-scoped overlay host (`DropdownHost` rendered inside `NewTaskSheet`'s `pageSheet` root `View`, outside its `ScrollView` — avoiding nested iOS `Modal` presentations and iPad centered-sheet coordinate drift).
   - Dismiss the keyboard and let sheet layout settle before measuring trigger coordinates relative to `DropdownHost`, clamp and scroll strictly within the sheet's measured bounds (opening below or flipping above), and fire `Haptics.selectionAsync()` on selection.
   - Project rows include a compact code-well badge (`TF`, `FLR`, etc.) + project name + muted branch + trailing Pen `check`.
   - Agent rows include the Pen agent mark + display name + `SDK` tag + trailing Pen `check`, separated by a subtle divider from `No agent`.

## Theme Compatibility

- All colors derive from Taskflow's `MobileTheme` (`packages/mobile/src/lib/theme-build.ts`) — zero hardcoded palette hex values in components.
- Works across all 17 bundled themes (dark themes including Baby Sleep, Journal Dark, Catppuccin Mocha, Gruvbox Dark, Tokyo Night, Rosé Pine, and light themes including Journal Light) plus user-imported themes.
- `packages/mobile/src/lib/theme-build.test.ts` enforces `>= 4.5:1` contrast across all 17 bundled themes + imported edge cases for every newly introduced foreground/surface pair: agent pills (`claude`, `codex`, `shell`), standalone behind pill (`behindPillText` on `behindPillFill`), combined/diff git badge (`gitBehindText`, `gitAddText`, `gitDelText` on `gitBadgeFill`), `successForeground` on `success`, `selectedForeground` on `selected`, and `glassFallbackForeground` on `glassFallbackFill`.

## Non-Goals

- No backend, WebSocket protocol, `@taskflow/mobile-core`, or `@taskflow/shared` schema changes.
- No new product features (no model selector in sidebar, no git actions, no push notifications, no terminal input for CLI sessions).
- No changes to desktop `packages/ui` or `packages/session-ui`.
- No Android work.

## Constraints

- Use `bun` only; no `as any`; export only what is used; `oxlint` passes with zero warnings; `tsc --noEmit` passes cleanly.
- Taskflow builds must never read BearingKind at build/runtime: synced Pen SVGs and Rubik `.ttf` files are committed under `packages/mobile/`.
- Every new bundled font (`Rubik` OFL-1.1) is added to `THIRD_PARTY_LICENSES.md` and `gen-licenses.ts`, and `packages/mobile/src/generated/licenses.json` is regenerated in the same section that adds each new font or npm dependency (`Rubik` in Section 1, `expo-glass-effect` in Section 2).
- Verify every redesigned screen on physical iPhone 15 Pro and iPad Pro via `agent-device` screenshots.
