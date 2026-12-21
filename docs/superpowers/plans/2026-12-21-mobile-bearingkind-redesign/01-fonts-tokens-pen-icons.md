# Section 1: Rubik Fonts, BearingKind Tokens & Pen Icons

## Goal

Lay the visual foundation for `packages/mobile`: bundled Rubik fonts with license notices, BearingKind layout/type tokens, contrast-verified `MobileTheme` extensions for every new surface and pill pairing, authentic BearingKind Pen icons rendered via `react-native-svg`, clean zero-warning lint baseline, and a rebuilt dev client confirming Rubik loads natively.

## Deliverables

### 1. Bundle Rubik Fonts & Update Licensing
- Copy Rubik static `.ttf` cuts (`Rubik-Regular.ttf`, `Rubik-Medium.ttf`, `Rubik-SemiBold.ttf`, `Rubik-Bold.ttf`) and `Rubik-OFL.txt` (copied from `@expo-google-fonts/rubik/LICENSE_FONT`) into `packages/mobile/assets/fonts/`. Verify each `.ttf` PostScript `name` table matches `Rubik-Regular`, `Rubik-Medium`, `Rubik-SemiBold`, `Rubik-Bold`.
- Register all 4 `.ttf` files in `packages/mobile/app.config.ts` inside the existing `expo-font` plugin `fonts` array alongside `JetBrainsMono-Regular.ttf` and `JetBrainsMono-Bold.ttf`.
- Add the `## Rubik` OFL-1.1 notice section to `THIRD_PARTY_LICENSES.md` (matching the existing `JetBrains Mono` font notice), add the `"Rubik"` entry in `packages/mobile/scripts/gen-licenses.ts` reading `assets/fonts/Rubik-OFL.txt`, and run `bun packages/mobile/scripts/gen-licenses.ts` right in this section.
- In `packages/mobile/src/theme/ThemeProvider.tsx`:
  - Export `FONT_SANS = { regular: "Rubik-Regular", medium: "Rubik-Medium", semibold: "Rubik-SemiBold", bold: "Rubik-Bold" } as const` alongside `FONT_CODE = "JetBrainsMono-Regular"` and `FONT_CODE_BOLD = "JetBrainsMono-Bold"`.
  - Omit `fontWeight` whenever using `FONT_SANS.*` on React Native `<Text>` so iOS CoreText uses the exact static cut without system-font fallback.

### 2. BearingKind Typography & Layout Tokens (`tokens.ts`, `type.ts`, `AppText.tsx`)
- Add `packages/mobile/src/ui/tokens.ts` exporting:
  - `SPACING = { xs: 4, sm: 8, md: 16, lg: 24, xl: 32, xxl: 48 } as const`
  - `RADIUS = { sm: 8, md: 18, lg: 24, pill: 999 } as const`
  - `CONTROL_HEIGHT = { sm: 36, md: 44, lg: 52 } as const`
  - `SIDEBAR_RAIL = { projectInset: 0, chevronWidth: 44, taskInset: 32, taskPadLeft: 12, contentX: 44 } as const` (non-overlapping `44 pt` chevron column + exact `44 pt` left rail shared by project names, task titles, and expanded workspace content).
- Update `packages/mobile/src/ui/type.ts` to expose BearingKind's type scale (`xs: 12`, `sm: 14`, `md: 16`, `lg: 20`, `xl: 28`, `display: 36` + `LINE_HEIGHT`) while keeping existing `TYPE` keys intact until Sections 3–5 migrate callers.
- Add `packages/mobile/src/ui/AppText.tsx`: thin `Text` wrapper defaulting to `fontFamily: FONT_SANS.regular` with `weight?: "regular" | "medium" | "semibold" | "bold"` and `mono?: boolean`.

### 3. Extend `MobileTheme` & Contrast Gates (`theme-build.ts` & `theme-build.test.ts`)
Add derived, contrast-checked tokens to `MobileTheme`:
- `isLight: boolean` (`isLightColor(background)`)
- `subtleSurface: string` (`mixColors(foreground, background, 0.04)`)
- `selectedForeground: string` (`ensureContrast(foreground, [selected], TEXT_FLOOR, foreground)`)
- `destructiveTintForeground: string` (`ensureContrast(foreground, [destructiveTint], TEXT_FLOOR, foreground)`) — used for body/error text on `destructiveTint` surfaces (`loadErrorStrip`, `UnreachableNotice`, `FailedWorktreeRecoveryBox`, `NewTaskSheet` failure card) so text stays `>= 4.5:1` instead of falling below AA with `mutedForeground` on `destructiveTint`
- `successForeground: string` (`ensureContrast(token("--success-foreground", background, success), [success], TEXT_FLOOR, background)`) — used by `Approve plan` and success pills
- `glassFallbackFill: string`, `glassFallbackForeground: string`, `glassRim: string`, `dropdownSurface: string` — contrast-checked for glass fallback buttons & frosted dropdown rows on both dark and light themes
- `gitBadgeFill: string` (`mixColors(muted, background, 0.68)`), `gitAddText: string` (`ensureContrast(ansiGreen, [gitBadgeFill], TEXT_FLOOR, foreground)`), `gitDelText: string` (`ensureContrast(ansiRed, [gitBadgeFill], TEXT_FLOOR, foreground)`), `gitBehindText: string` (`ensureContrast(info, [gitBadgeFill], TEXT_FLOOR, foreground)`) — `gitBehindText` is used whenever `↓N` is drawn on `gitBadgeFill` (combined project diff+behind badge and task git badges), preventing low contrast in Deus/Dracula/Gruvbox/Kanagawa/Posterpole
- `behindPillFill: string` (`infoTint`), `behindPillText: string` (`ensureContrast(info, [infoTint], TEXT_FLOOR, foreground)`) — used strictly on the standalone behind-only project pill (`behindPillFill`)
- `agentClaudeFill`, `agentClaudeText`, `agentClaudeBorder` (derived from `warning` + `ansiYellow`, verified `>= 4.5:1` text on fill)
- `agentCodexFill`, `agentCodexText`, `agentCodexBorder` (derived from `success` + `ansiGreen`, verified `>= 4.5:1` text on fill)
- `agentShellFill`, `agentShellText`, `agentShellBorder` (derived from `info` + `ansiBlue`, verified `>= 4.5:1` text on fill)
- Update `packages/mobile/src/lib/theme-build.test.ts` to assert `>= 4.5:1` for every new foreground/surface pair across all 17 bundled themes and imported dark/light edge cases.

### 4. Sync & Render Authentic Pen Icons
- Add `scripts/pen-icons/mobile-manifest.ts` listing the 26 mobile Pen icons:
  - Root (`""`): `arrow`, `check`, `chevron`, `close`, `help`, `notes`, `plus`, `qr`, `restart`, `settings`, `warning`
  - `taskflow`: `agent-antigravity`, `agent-claude`, `agent-codex`, `agent-kimi`, `agent-opencode`, `agent-pi`, `archive`, `git-branch`, `maximize`, `monitor`, `search`, `stop`, `terminal`, `wifi-off`
  - `journal`: `photo-add`
- Add a dedicated mobile transform `svgMobile(svg, id)` + `mobilePenSourcesModule(entries)` in `scripts/pen-icons/transform.ts`:
  - Unlike desktop `svgInner` (which strips `<svg>` and rewrites `bst-<id>-` to `__PEN__-`), `svgMobile` validates and preserves the outer `<svg viewBox="0 0 24 24">...</svg>`, strips `xmlns`/`width`/`height` so `SvgAst` sizes via `override`, verifies `currentColor` and internal `bst-<id>-` references resolve cleanly, and fails on unresolved `url(#...)` refs.
  - Add checkout-local fixture unit tests for `svgMobile` / `mobilePenSourcesModule` (no BearingKind checkout needed in unit tests).
- Extend `scripts/sync-pen-icons.ts` with `--target desktop | mobile | all` (default `desktop` for backward compatibility) writing `packages/mobile/src/ui/pen-icons.generated.ts`.
- Create `packages/mobile/src/ui/pen-icon-names.ts` (plain `.ts` module to satisfy `react-refresh/only-export-components`) exporting `agentPenIconName(type: SessionRef["type"]): MobilePenIconName`.
- Create `packages/mobile/src/ui/PenIcon.tsx` following BearingKind's RN 0.88 pattern:
  - Parse each generated SVG string once via `parse` from `react-native-svg` into a module-level `Map<MobilePenIconName, JsxAST | null>` and render `<SvgAst ast={...} override={{ color, width: size, height: size }} />`.
  - Support `turn?: "mirror" | "down" | "up"` (`mirror`: `[{ scaleX: -1 }]`, `down`: `[{ rotate: "90deg" }]`, `up`: `[{ rotate: "-90deg" }]`), omitting the `transform` key completely when `turn === undefined`.
- Update `packages/mobile/src/ui/Icons.tsx` to wrap `PenIcon` for all existing icon components (`ChevronIcon`, `PlusIcon`, `MachinesIcon`, `BranchIcon`, `SlidersIcon`, `PaperclipIcon`, `ExpandIcon`).
- Clean up the existing baseline lint warning in `packages/mobile/src/session/html-render/HtmlRenderRow.tsx` (move `htmlRenderRowHeight` into a plain `.ts` module e.g. `html-render-metrics.ts` and update its callers/tests) so `bun run lint` enforces 0 warnings from Section 1 onward.
- Update `react-native-svg` mocks in `packages/mobile/src/session/ChatFeed.test.tsx` and `packages/mobile/src/session/html-render/HtmlRender.test.tsx` to stub `parse` and `SvgAst`.

## Verification

- `bun scripts/sync-pen-icons.ts --target mobile --check` and `--target desktop --check` both exit 0 (when BearingKind checkout is present).
- Run `bun test` on mobile unit tests + `scripts/pen-icons/` tests (run UI test files one at a time from repo root: `bun test packages/mobile/src/session/ChatFeed.test.tsx`, `bun test packages/mobile/src/session/html-render/HtmlRender.test.tsx`).
- `bun --cwd packages/mobile run typecheck` and `bun run lint` pass with 0 warnings.
- Run `APP_VARIANT=development bunx expo prebuild --platform ios --no-install` and verify all 4 `Rubik-*.ttf` files appear in `ios/Taskflow/Info.plist` (`UIAppFonts`); rebuild the dev client via `bun --cwd packages/mobile run ios:device -- --udid 00008130-001E1D611ABA001C` (invoking `packages/mobile/scripts/install-device.ts`, which requires `--udid`) or `bun --cwd packages/mobile run ios:sim` so the native binary carries the fonts (visual rendering of Rubik on device is confirmed in Section 2 once `NavBar`, `Button`, and `Field` adopt `AppText`).
