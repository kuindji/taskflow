# Section 1: Bundled BST & Journal Themes and Light-Theme Support

## Architecture Overview

Taskflow's theme pipeline is centralised in `@taskflow/shared`:
1. `packages/shared/src/themes/bundled/*.json` holds `ThemeSource` records (`version: 1`, `origin: "bundled"`, 6 core terminal colours, 16 ANSI colours, optional CSS variable `overrides`).
2. `packages/shared/src/themes/index.ts` exports `bundledThemes` (sorted alphabetically by `id`).
3. `deriveTheme(source)` (`packages/shared/src/themes/derive.ts`) produces `css: CssVariables` (applying `overrides` on top) and `xterm: XtermTheme` (with `xterm.background = css["--card"]`).
4. Backend `ThemeService.listAll()` serves `[...bundledThemes, ...userThemes]` over `THEMES_LIST`.
5. Desktop `useThemeStore` + `useTheme` applies `resolved.css` to `document.documentElement`, updates Monaco via `updateMonacoTheme(resolved)`, and re-themes cached xterm instances via `terminal-lifecycle.ts`.
6. Mobile `ConnectionProvider` resolves the machine's active `themeId` via `pickThemeRecord()` and computes `MobileTheme` via `buildMobileTheme(source)` (`packages/mobile/src/lib/theme-build.ts`).

Because all 14 existing bundled themes are dark, adding `journal-light` (the first built-in light theme) also requires cohesive light-polarity adaptations across desktop UI, Markdown/Mermaid/Prism previews, Monaco, and mobile native appearance — without changing `ThemeSource`, `ResolvedTheme`, or `MobileTheme`.

---

## Task 1: Shared `isLightColor` helper

**Files:**
- Modify `packages/shared/src/themes/color-utils.ts`
- Modify `packages/shared/tests/themes/color-utils.test.ts`

`packages/shared/src/index.ts` already re-exports `*` from `./themes/color-utils`, so adding `isLightColor` exposes it to desktop and mobile with no edits to `index.ts`.

Implementation:
- Add `const LIGHT_LUMINANCE_THRESHOLD = Math.sqrt(0.05 * 1.05) - 0.05;` (the exact WCAG midpoint `≈ 0.1791` where `#000000` and `#ffffff` have equal contrast).
- Export `isLightColor(value: string): boolean`:
  - Parses `value` with `parseCssColor(value)`.
  - Returns `false` when `null` (safe fallback to dark polarity for unparseable CSS values like `var(...)`).
  - Returns `relativeLuminance(color) > LIGHT_LUMINANCE_THRESHOLD`.

---

## Task 2: Bundled Theme JSONs & Registration

**Files:**
- Create `packages/shared/src/themes/bundled/baby-sleep.json`
- Create `packages/shared/src/themes/bundled/journal-dark.json`
- Create `packages/shared/src/themes/bundled/journal-light.json`
- Modify `packages/shared/src/themes/index.ts`

### 2a. `baby-sleep.json` ("Baby Sleep")
Mapped from `babySleepTheme` (`baby-sleep.theme.ts`) and `reportingPalette` (`reporting-palette.ts`):
- `colors.background`: `#100d14` (`canvas`)
- `colors.foreground` / `selectionText`: `#f2ddc2` (`text`)
- `colors.selection`: `#302837` (`surfaceMuted` -> `--secondary`, `--muted`, xterm selection)
- `colors.cursor` / `cursorText`: `#ff9638` (`primary`) / `#211309` (`onPrimary`)
- `ansi` (all colours >= 3.5:1 on `#211b27` xterm/card background):
  - `black`: `#7a6e82` (`3.50:1` on `#211b27`, darker than `brightBlack` so `SGR 30` stays legible)
  - `red`: `#c95063` (`danger`), `brightRed`: `#de6f80`
  - `green`: `#5d9b55` (`success`), `brightGreen`: `#79b870`
  - `yellow`: `#f1a45b` (`reportingPalette.day`), `brightYellow`: `#f6be78`
  - `blue`: `#6686e8` (`reportingPalette.night`), `brightBlue`: `#88a3f2`
  - `magenta`: `#c9a7e8` (`reportingPalette.note`), `brightMagenta`: `#dcc3f2`
  - `cyan`: `#6bc5c1`, `brightCyan`: `#8cd9d5`
  - `white`: `#d8c5ae`, `brightWhite`: `#f2ddc2` (`text`)
  - `brightBlack`: `#a99aae` (`textMuted`, `6.33:1` on `#211b27`)
- `overrides`:
  - `--card`: `#211b27` (`surface`; sets `xterm.background = "#211b27"` and mobile `card` at `1.148` vs `#100d14`)
  - `--popover`: `#292230` (`sheet`)
  - `--accent`, `--ring`, `--sidebar-accent`, `--sidebar-ring`, `--chart-1`: `#ff9638` (`primary`)
  - `--accent-foreground`, `--sidebar-accent-foreground`: `#211309` (`onPrimary`, `8.32:1`)
  - `--destructive-foreground`: `#000000` (`4.81:1` on `#c95063`)
  - `--warning`: `#d17a2e` (`warning`), `--warning-foreground`: `#211309` (`5.62:1`)
  - `--border`, `--input`, `--sidebar-border`: `#514657` (`border`)
  - `--island-base`: `rgba(33, 27, 39, 0.5)`, `--dialog-shell`: `#141017`, `--window-shell-fullscreen`: `#110e14`

### 2b. `journal-dark.json` ("Journal Dark")
Mapped from `darkTheme` (`packages/journal-app/src/palettes.ts`):
- `colors.background`: `#090909` (`canvas`)
- `colors.foreground` / `selectionText`: `#f2f1f0` (`text`)
- `colors.selection`: `#303030` (`surfaceMuted` -> `--secondary`, `--muted`, `--popover`)
- `colors.cursor` / `cursorText`: `#d97fa3` / `#090909`
- Accent note: Journal Dark reserves `#873355` for button fills (`primaryFill`) because `#873355` has only `2.14:1` contrast on `#1c1c1c`. Because Taskflow uses `--accent` for both text links/icons/Monaco keywords and button fills, we lift Journal's signature plum hue (~336°) to `#d97fa3` (`6.10:1` on `#1c1c1c`, `7.13:1` on `#090909`, `7.13:1` with `#090909` text).
- `ansi` (all colours >= 3.7:1 on `#1c1c1c` xterm/card background):
  - `black`: `#767676` (`3.75:1` on `#1c1c1c`, darker than `brightBlack` so `SGR 30` stays legible)
  - `red`: `#ff8c80` (`danger`), `brightRed`: `#ffa69d`
  - `green`: `#7ed090` (`success`), `brightGreen`: `#9be0aa`
  - `yellow`: `#f0b64d` (`warning`), `brightYellow`: `#f5c976`
  - `blue`: `#7fb3e8`, `brightBlue`: `#9ec6ef`
  - `magenta`: `#d97fa3`, `brightMagenta`: `#e5a0bc`
  - `cyan`: `#7cc7cc`, `brightCyan`: `#9dd8dc`
  - `white`: `#dadada` (`darkQuote.paper`), `brightWhite`: `#f2f1f0` (`text`)
  - `brightBlack`: `#bdbdbd` (`textMuted`, `9.07:1` on `#1c1c1c`)
- `overrides`:
  - `--card`: `#1c1c1c` (`surface` / `sheet`; sets `xterm.background = "#1c1c1c"` and mobile `card` at `1.168` vs `#090909`)
  - `--accent`, `--ring`, `--sidebar-accent`, `--sidebar-ring`, `--chart-1`: `#d97fa3`
  - `--accent-foreground`, `--sidebar-accent-foreground`: `#090909`
  - `--destructive-foreground`, `--success-foreground`, `--warning-foreground`: `#000000`
  - `--border`, `--input`, `--sidebar-border`: `#555555` (`border`)
  - `--island-base`: `rgba(28, 28, 28, 0.5)`, `--dialog-shell`: `#111111`, `--window-shell-fullscreen`: `#0e0e0e`

### 2c. `journal-light.json` ("Journal Light")
Mapped from `lightTheme` (`packages/journal-app/src/palettes.ts`):
- `colors.background`: `#f2ede8` (`canvas`)
- `colors.foreground` / `selectionText`: `#30242a` (`text`)
- `colors.selection`: `#e1d9d3` (`surfaceMuted` -> `--secondary`, `--muted`, and xterm WebGL opaque selection at `1.39:1` vs `#ffffff`, keeping all primary ANSI colours >= `4.5:1` when selected in WebGL and all 16 ANSI colours >= `3.37:1` in WebGL / >= `4.28:1` in Canvas)
- `colors.cursor` / `cursorText`: `#873355` (`primary`) / `#fcf4e6` (`onPrimary`)
- `ansi` (all colours >= 4.5:1 on `#ffffff` xterm/card background):
  - `black`: `#30242a` (`text`, `14.88:1` on `#ffffff`)
  - `red`: `#b0253f` (`danger`, `6.60:1`), `brightRed`: `#c93852` (`5.03:1`)
  - `green`: `#2c6b3d` (`success`, `6.41:1`), `brightGreen`: `#39824d` (`4.69:1`)
  - `yellow`: `#82520d` (`warning`, `6.64:1`), `brightYellow`: `#9c6619` (`4.85:1`)
  - `blue`: `#2d5a8c` (`7.11:1`), `brightBlue`: `#3d70a8` (`5.15:1`)
  - `magenta`: `#873355` (`primary` burgundy, `7.97:1`), `brightMagenta`: `#a3456b` (`5.80:1`)
  - `cyan`: `#1c6670` (`6.54:1` on `#ffffff`, `4.69:1` on `#e1d9d3` WebGL selection), `brightCyan`: `#277c88` (`4.86:1`)
  - `white`: `#7a6e74` (`4.87:1`), `brightWhite`: `#52464d` (`8.97:1`)
  - `brightBlack`: `#63575e` (`textMuted`, `6.87:1`)
- `overrides`:
  - `--card`: `#ffffff` (`surface`; sets `xterm.background = "#ffffff"` and mobile `card` at `1.163` vs `#f2ede8`)
  - `--popover`: `#fcf9f6` (`sheet`)
  - `--secondary-foreground`: `#30242a`
  - `--accent`, `--ring`, `--sidebar-accent`, `--sidebar-ring`, `--chart-1`: `#873355` (`primary`)
  - `--accent-foreground`, `--sidebar-accent-foreground`: `#fcf4e6` (`onPrimary`, `7.30:1`)
  - `--destructive-foreground`, `--success-foreground`, `--warning-foreground`, `--info-foreground`: `#ffffff`
  - `--border`, `--input`, `--sidebar-border`: `#cec4bd` (`border`)
  - `--island-base`: `rgba(225, 217, 211, 0.55)`
  - `--dialog-shell`: `#ebe4de`
  - `--window-shell-fullscreen`: `#e5ddd6`

Register `baby-sleep`, `journal-dark`, and `journal-light` alphabetically in `packages/shared/src/themes/index.ts`.

---

## Task 3: Desktop Light-Theme Polarity & Surface Support

**Files:**
- Modify `packages/ui/src/hooks/useTheme.ts`
- Modify `packages/ui/src/styles/global.css`
- Modify `packages/ui/src/styles/prism-one-dark.css`
- Modify `packages/ui/src/components/AppShell.tsx`
- Modify `packages/ui/src/components/ResizeHandle.tsx`
- Modify `packages/ui/src/components/ui/button.tsx`
- Modify `packages/ui/src/components/ui/badge.tsx`
- Modify `packages/ui/src/components/schedules/ScheduleManagementDialog.tsx`
- Modify `packages/ui/src/components/panes/MarkdownPaneImpl.tsx`
- Modify `packages/ui/src/components/panes/markdown/MermaidBlock.tsx`
- Modify `packages/ui/src/lib/monaco-theme.ts`

Changes:
1. **`packages/ui/src/hooks/useTheme.ts`**:
   - Set `root.dataset.theme = mode;` and `root.style.colorScheme = mode;` (`"light"` or `"dark"` from `isLightColor(resolved.css["--background"])`).
2. **`packages/ui/src/styles/global.css`**:
   - `@custom-variant dark (&:where(:root:not([data-theme="light"]), :root:not([data-theme="light"]) *));`
   - `:root[data-theme="light"] { --window-shell: var(--sidebar-background); --opencode: var(--foreground); --opencode-foreground: var(--background); }`
   - Scrollbars: `color-mix(in srgb, var(--foreground) 18%, transparent)` and `28%`.
   - Markdown even rows: `color-mix(in srgb, var(--secondary) 35%, transparent)`.
   - `.markdown-preview`: bind `--tw-prose-body`, `--tw-prose-headings`, `--tw-prose-lead`, `--tw-prose-links`, `--tw-prose-bold`, `--tw-prose-counters`, `--tw-prose-bullets`, `--tw-prose-hr`, `--tw-prose-quotes`, `--tw-prose-quote-borders`, `--tw-prose-captions`, `--tw-prose-code`, `--tw-prose-pre-code`, `--tw-prose-pre-bg`, `--tw-prose-th-borders`, `--tw-prose-td-borders` to Taskflow theme variables.
3. **`packages/ui/src/styles/prism-one-dark.css`**:
   - Add `:root[data-theme="light"] .prismjs` rules using Taskflow CSS variables with `text-shadow: none` and subtle `border: 1px solid var(--border)`.
4. **`packages/ui/src/components/AppShell.tsx`**:
   - Replace hardcoded browser shell `bg-[#2a2a2a]` with `bg-(--window-shell-fullscreen)`.
5. **`packages/ui/src/components/ResizeHandle.tsx`**:
   - Replace `rgba(255, 255, 255, 0.4)` with `color-mix(in srgb, var(--foreground) 40%, transparent)`.
6. **`packages/ui/src/components/ui/button.tsx` and `badge.tsx`**:
   - Destructive variant: `bg-destructive text-destructive-foreground hover:brightness-95 dark:hover:brightness-110` (preserves and improves contrast on hover in both light and dark themes).
   - `button.tsx` ghost variant: `text-foreground/90 hover:bg-accent hover:text-accent-foreground dark:hover:bg-accent/25 dark:hover:text-foreground`.
7. **`packages/ui/src/components/schedules/ScheduleManagementDialog.tsx`**:
   - Replace hardcoded `border-red-500/30 bg-red-500/10 text-red-400` / `hover:text-red-300` with `border-destructive/30 bg-destructive/10 text-destructive` / `hover:text-destructive/80`.
8. **`packages/ui/src/components/panes/MarkdownPaneImpl.tsx`**:
   - Gate `prose-invert` on `!isLight` from `useThemeStore((s) => isLightColor(s.resolved.css["--background"]))`.
9. **`packages/ui/src/components/panes/markdown/MermaidBlock.tsx`**:
   - Subscribe to `isLight`, re-initialize Mermaid (`"default"` vs `"dark"`) when polarity changes, and re-render with unique ID `mermaid-${sanitizedId}-${renderId}`.
10. **`packages/ui/src/lib/monaco-theme.ts`**:
    - `base: isLight ? "vs" : "vs-dark"`.
    - Light-mode alphas: `editor.selectionBackground` `0.12`, `editor.findMatchBackground` / `inputOption.activeBackground` `0.12`, `editor.findMatchHighlightBackground` `0.08` (all tokens >= 4.58:1 on both `--background` and `--card`).

---

## Task 4: Mobile Light-Theme Polarity & Compatibility

**Files:**
- Modify `packages/mobile/src/App.tsx`
- Modify `packages/mobile/src/lib/theme-pick.ts`

Changes:
1. **`packages/mobile/src/App.tsx`**:
   - Compute `const isLight = isLightColor(theme.background);`.
   - Spread `isLight ? DefaultTheme : DarkTheme` into `navTheme`.
   - Render `<StatusBar barStyle={isLight ? "dark-content" : "light-content"} />`.
   - Call `Appearance.setColorScheme(isLight ? "light" : "dark")` in a `useEffect`.
2. **`packages/mobile/src/lib/theme-pick.ts`**:
   - `findTheme(id, records)` checks `records.find((t) => t.id === id) ?? bundledThemes.find((t) => t.id === id)`.
   - `themeSelectionNeedsFetch(previousId, themeId, records)`:
     - When `records.length === 0`, delegates to `needsThemeRefetch(themeId, records)`.
     - When `records.length > 0`, checks `const hostRecord = records.find((t) => t.id === themeId)`: if absent -> `true` (host selected an ID not yet advertised); else `themeId !== previousId && hostRecord.source.origin !== "bundled"`.

---

## Task 5: Tests & Verification

**Files:**
- Modify `packages/shared/tests/themes/color-utils.test.ts`
- Modify `packages/shared/tests/themes/derive.test.ts`
- Modify `packages/backend/tests/services/theme-service.test.ts`
- Modify `packages/mobile/src/lib/theme-build.test.ts`
- Modify `packages/mobile/src/lib/theme-pick.test.ts`

Run all relevant tests, `bun run typecheck`, `bun run lint`, and `bun fmt <modified files>`.
