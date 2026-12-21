# Section 2: Frosted Glass Chrome, Gradient Headers & TaskTray Dropdown

## Goal

Install `expo-glass-effect`, build BearingKind's frosted glass and gradient-edge chrome primitives (`GlassSurface`, `GradientEdgeHeader`, `BottomGradientSkirt`, `AmbientGlow`), upgrade core primitives (`NavBar` keeping its in-flow default, borderless full-pill `Button`, borderless `Field`, `ListSection`), build the sheet-hosted TaskTray custom frosted `Dropdown`, and verify native autolinking in a rebuilt iOS dev client.

## Deliverables

### 1. Install `expo-glass-effect` (Worktree Procedure) & Regenerate Licenses
- **Worktree `bun install` prerequisite:** `packages/ui/package.json` references `@kuindji/pen-icons` via a relative `file:` tarball that resolves to `.worktrees/@kuindji/pen-icons/dist-pack/pen-icons.tgz` in this worktree. Before running `bun install`:
  1. Create temporary symlink `ln -s /Users/kuindji/Projects/@kuindji /Users/kuindji/Projects/taskflow/.worktrees/@kuindji`.
  2. Add `"expo-glass-effect": "~58.0.4"` to `packages/mobile/package.json` and run `bun install`.
  3. Remove the temporary symlink `rm /Users/kuindji/Projects/taskflow/.worktrees/@kuindji` and verify `git status` shows no stray symlink and `expo-glass-effect` resolves under `packages/mobile/node_modules`.
- Run `bun packages/mobile/scripts/gen-licenses.ts` to include `expo-glass-effect` (`MIT`) in `packages/mobile/src/generated/licenses.json`.

### 2. `GlassSurface.tsx` (iOS 26+ Liquid Glass + Matte / Reduce Transparency Fallback)
- Create `packages/mobile/src/ui/GlassSurface.tsx` modeled on BearingKind's `EditorGlassSurface.tsx`:
  - Helper `isLiquidGlassRuntimeAvailable()` checking `Platform.OS === "ios" && Number.parseInt(String(Platform.Version), 10) >= 26`, guarded with `try { isGlassEffectAPIAvailable() && isLiquidGlassAvailable() } catch { false }`.
  - Subscribe to `AccessibilityInfo.isReduceTransparencyEnabled()` / `reduceTransparencyChanged` via `useSyncExternalStore` (defaulting to disabled until initial query resolves).
  - When glass is enabled: render `<GlassView colorScheme={theme.isLight ? "light" : "dark"} glassEffectStyle="regular" style={style}>` (never setting `isInteractive` so nested `Pressable` touches stay reliable).
  - Fallback (iOS 18–25, Reduce Transparency, unit tests): `<View>` with `backgroundColor: theme.glassFallbackFill` (solid `theme.card` when Reduce Transparency is on) and subtle specular hairline `borderColor: theme.glassRim`.
- Export `GlassIconButton` (`40 × 40` circular pill with `hitSlop` to `44 pt` and `PenIcon`) and `GlassPillGroup` (rounded-full capsule grouping adjacent icon actions like `+` and `monitor`).

### 3. Gradient-Edge Chrome (`packages/mobile/src/ui/Chrome.tsx`)
Build with `react-native-svg` (`Svg`, `Defs`, `LinearGradient`, `RadialGradient`, `Stop`, `Rect`) so gradients add no extra native module:
- **`GradientEdgeHeader`**:
  - Absolutely positioned top overlay (`pointerEvents="box-none"`), accepting `topSafeArea?: boolean` (default `true`), `onMeasuredHeight?: (height: number) => void`, and `children`.
  - Measures its own height via `onLayout` (reporting the rendered height including top inset so callers with multi-row headers such as iPad's `WorkspacePane` get exact clearance rather than a hardcoded constant).
  - Draws a `pointerEvents="none"` multi-stop vertical `LinearGradient` spanning the header plus a `22 pt` fade tail below (`theme.background` at opacity `1` through `56%`, `0.82` at `78%`, `0` at `100%`).
- **`BottomGradientSkirt`**:
  - Export `BOTTOM_SKIRT_HEIGHT = 28`.
  - A `pointerEvents="none"` `28 pt` upward `LinearGradient` (`0` at `0%`, `0.94` at `55%`, `1` at `100%` of `theme.background`) positioned directly above an in-flow bottom dock (`position: "absolute", left: 0, right: 0, bottom: "100%", height: BOTTOM_SKIRT_HEIGHT`).
  - Because the dock itself stays in normal flex layout (inside `KeyboardAvoider` or sheet containers), multiline composer growth, attachment strips, banners, and `LegendList` `maintainScrollAtEnd` never collide with an absolute overlay. Scroll views sitting directly above a skirt add `paddingBottom >= BOTTOM_SKIRT_HEIGHT + 12` (`40 pt`) and position floating bottom controls (e.g. `"Jump to latest"`) at `bottom: BOTTOM_SKIRT_HEIGHT + 10` (`38 pt`) so scroll-end content and pills sit completely clear above the fade.
- **`AmbientGlow`**:
  - Full-bleed `pointerEvents="none"` background layer with two soft `RadialGradient` stops (`theme.accent` bottom-right, `theme.success` bottom-left; halved opacity when `theme.isLight`).

### 4. Upgrade Core Primitives (Backward-Compatible Defaults)
- **`NavBar.tsx`**:
  - **Preserve in-flow rendering by default (`floating = false`)** so existing screens (`Machines`, `Pair`, `Archived`, `Licenses`, `HtmlRenderScreen`) do not get covered or double-insetted before Sections 4 and 5 migrate each screen's safe area and scroll padding together.
  - When `floating={true}`, wraps its bar in `<GradientEdgeHeader>`.
  - Left slot: `GlassIconButton` (`arrow`, `turn="mirror"`, `theme.accent`, `accessibilityLabel="Back"`).
  - Center slot: `AppText weight="semibold"` (`17 pt`, centered) + optional `subtitle?: ReactNode`.
  - Right slot: optional `right?: ReactNode` (glass pill button or `GlassIconButton`).
- **`Button.tsx`**:
  - BearingKind full-pill buttons (`borderRadius: RADIUS.pill`, `minHeight: CONTROL_HEIGHT.md` (`44 pt`), `size?: "md" | "sm"` with `sm = 36 pt`).
  - Variants: `"default"` (kept as compatible alias for `"surface"` so existing callers such as `ApprovalCard.tsx` stay type-safe in Section 2), `"primary"` (`theme.accent`), `"secondary"` (`theme.secondary`), `"surface"` (`theme.card`), `"subtle"` (`theme.subtleSurface`), `"success"` (`theme.success` + `theme.successForeground`), `"danger"` (`theme.destructive`), `"ghost"` (transparent + `theme.accent`). **Zero borders on all variants.**
  - Optional leading `icon?: MobilePenIconName` rendered beside the `Rubik-SemiBold` label.
- **`Field.tsx`**:
  - Borderless BearingKind input (`backgroundColor: theme.secondary`, `borderRadius: 14`, `minHeight: 44`, `paddingHorizontal: 15`, `borderWidth: 0`), `Rubik-SemiBold` `13 pt` label, `15–16 pt` text (`FONT_SANS.regular` or `FONT_CODE`).
- **`ListSection.tsx` (new)**:
  - Optional `title` (`Rubik-SemiBold`, `13 pt`, `theme.mutedForeground`), borderless `18 pt` `theme.card` container, subtle internal row dividers, and optional `footer` caption (`12 pt`).

### 5. Sheet-Hosted TaskTray Custom Frosted Dropdown (`Dropdown.tsx` & `dropdown-placement.ts`)
Avoid nested iOS `Modal` presentations (which fail or misalign inside `NewTaskSheet`'s `presentationStyle="pageSheet"` `<Modal>` on iPhone and centered iPad sheets):
- **`dropdown-placement.ts` (pure logic + unit tests)**:
  - `computeDropdownPlacement({ anchor, hostSize, safeInsets, itemCount, hasDivider, maxHeight })`: computes `{ top, left, width, maxScrollHeight, flippedAbove }` relative to the hosting container's own coordinate space; flips above when space below is insufficient; clamps strictly inside `hostSize` minus `safeInsets`; guards against zero/NaN rects.
- **`DropdownHost` + `Dropdown` (`packages/mobile/src/ui/Dropdown.tsx`)**:
  - `DropdownHost` wraps a sheet or screen root `View` (placed **outside** its `ScrollView`), provides context for opening/closing one active dropdown at a time, and renders the full-container dismissal scrim + positioned frosted `GlassSurface` popover directly as a sibling above the scroll view.
  - On trigger press:
    1. If the software keyboard is open, call `Keyboard.dismiss()` and wait for `keyboardDidHide` (with a `350 ms` fallback timer, matching TaskTray's `IOSDropdownPresenter`) before measuring so the trigger has finished settling.
    2. Measure both the trigger and the `DropdownHost` root via `measureInWindow` (converting trigger rect into host-local coordinates: `x = trigger.x - host.x`, `y = trigger.y - host.y`) and call `computeDropdownPlacement`.
  - **Trigger**: borderless `14 pt`-rounded `theme.secondary` control (`minHeight: 44`, `paddingHorizontal: 14`) with leading `codeWell` or `PenIcon`, `Rubik-Medium` value, optional muted mono metadata (`(main)`, `SDK`), and trailing `PenIcon name="chevron"` (`"down"` closed, `"up"` open). Shows a subtle `1.5 pt` `theme.accent` open rim only while open.
  - **Popover**: `GlassSurface` (`borderRadius: 14`, `padding: 5`, drop shadow), internal `ScrollView` capped to `maxScrollHeight`, `minHeight: 40` rows (`borderRadius: 8`, `paddingHorizontal: 10`), `codeWell` or `PenIcon` leading slot, `Rubik-Regular` (`Rubik-SemiBold` when selected) title, optional right mono metadata, trailing `18 pt` `PenIcon name="check"` column, optional section divider (`dividerBefore`), and `Haptics.selectionAsync()` on selection (closing overlay before firing `onSelect`).

### 6. Update Test SVG Mocks
- Update `react-native-svg` mocks in `packages/mobile/src/session/ChatFeed.test.tsx` and `packages/mobile/src/session/html-render/HtmlRender.test.tsx` to also stub `Defs`, `LinearGradient`, `RadialGradient`, `Stop`, and `Rect`, plus `expo-glass-effect` where `NavBar` is imported.

## Verification

- Unit tests for `dropdown-placement.ts` (below, flip above, host clamping, centered iPad sheet coordinates, zero-rect guard) and `GlassSurface` fallback logic.
- Run `bun test` on mobile unit tests and UI test files (one file at a time from repo root).
- `bun --cwd packages/mobile run typecheck` and `bun run lint` pass with 0 warnings.
- Run prebuild + pod install + rebuild dev client via `bun --cwd packages/mobile run ios:device -- --udid 00008130-001E1D611ABA001C` (or `bun --cwd packages/mobile run ios:sim`) to prove `expo-glass-effect` autolinks cleanly on iOS, and verify Rubik typography, native Liquid Glass, matte fallback, and Reduce Transparency rendering before handing off Section 2.
