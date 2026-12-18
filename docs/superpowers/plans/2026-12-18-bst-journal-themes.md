# BST and Journal Built-in Themes (TSK-16) Implementation Plan

**Task:** TSK-16 ("Bring BST and Journal themes to Taskflow")
**Goal:** Ship Baby Sleep Tracker's dark theme and BearingKind Journal's light and dark themes as built-in Taskflow themes across desktop UI, xterm, Monaco, Markdown/Wiki previews, and the native mobile app, keeping existing theme types and adding full light-theme polarity support for Journal Light.

**Sources (read-only):**
- Baby Sleep Tracker: `/Users/kuindji/Projects/BearingKind/baby-sleep/apps/baby-sleep-tracker/src/baby-sleep.theme.ts` and `apps/baby-sleep-tracker/src/components/lib/reporting-palette.ts`
- Journal: `/Users/kuindji/Projects/BearingKind/journal/packages/journal-app/src/palettes.ts`

**Tech stack:** TypeScript, Bun (`bun test`, `bun run typecheck`, `bun run lint`, `bun fmt`), Tailwind CSS v4, Monaco Editor, xterm.js, Mermaid, React Native / Expo.

## Themes Added

| ID | Display Name | Origin / Author | Mode | Source |
|---|---|---|---|---|
| `baby-sleep` | Baby Sleep | `bundled` / BearingKind | Dark | `babySleepTheme` + `reportingPalette` |
| `journal-dark` | Journal Dark | `bundled` / BearingKind | Dark | `journalPalettes.dark` |
| `journal-light` | Journal Light | `bundled` / BearingKind | Light | `journalPalettes.light` |

Fonts (Rubik in BST/Journal) are out of scope: Taskflow's `ThemeSource` defines colours only and fonts live in Settings → Appearance → Fonts.

## Sections

| # | File | Scope |
|---|---|---|
| 1 | [01-themes-and-light-support.md](2026-12-18-bst-journal-themes/01-themes-and-light-support.md) | Add `baby-sleep.json`, `journal-dark.json`, and `journal-light.json` to `@taskflow/shared`, register in `bundledThemes`, add shared `isLightColor` helper, adapt desktop light-theme polarity (`useTheme`, `global.css`, `prism-one-dark.css`, `AppShell`, `ResizeHandle`, `button`/`badge`, `ScheduleManagementDialog`, `MarkdownPaneImpl`, `MermaidBlock`, `monaco-theme`), adapt mobile light-theme polarity (`App.tsx`, `theme-pick.ts`), and add unit tests |

## Handoff

See [handoff.md](2026-12-18-bst-journal-themes/handoff.md) for status, key facts, and verification state.

## Plan Review Log

- **Round 1 (`gpt-6.2-sol`)**: 1 blocker, 4 majors, 2 minors — all verified against the codebase and folded into Section 1:
  - Blocker: light `--window-shell` (`var(--sidebar-background)`) and browser `AppShell` shell (`bg-(--window-shell-fullscreen)`).
  - Major 1: Markdown/Wiki conditional `prose-invert`, `.markdown-preview` `--tw-prose-*` token bindings, light `.prismjs` CSS variable rules, `MermaidBlock` live theme switching.
  - Major 2: `@custom-variant dark` bound to `data-theme`, `button`/`badge` destructive variants switched to `text-destructive-foreground` without `/60` dark wash.
  - Major 3: mobile `pickThemeRecord` prefers host `records` over `bundledThemes` (preserving backend `ThemeService`'s tested bundled-wins contract).
  - Major 4: `baby-sleep` (`#7a6e82`, `3.50:1`) and `journal-dark` (`#767676`, `3.75:1`) keep legible `ansi.black` with explicit `--card` and shell overrides.
  - Minor 1 & 2: Journal Light selection tuning and mobile `Appearance.setColorScheme`.
- **Round 2 (`gpt-6.2-sol`)**: 0 blockers, 3 majors, 3 minors — all verified and folded into Section 1:
  - Major 1: WebGL xterm paints `colors.selection` opaque before the 30% Canvas adjustment; set Journal Light `colors.selection` back to `#e1d9d3` (`1.39:1` vs white; all 7 chromatic primary ANSI colors + fg/muted >= `4.5:1` with `ansi.cyan: "#1c6670"`, all 16 ANSI colors >= `3.37:1` on WebGL and >= `4.28:1` on Canvas).
  - Major 2: `themeSelectionNeedsFetch` checks host-advertised `records` when loaded (`!hostRecord` -> fetch; `hostRecord.source.origin !== "bundled"` on id change -> fetch), so an older host importing a colliding ID triggers a refresh.
  - Major 3: `:root[data-theme="light"]` overrides `--opencode` / `--opencode-foreground` (`var(--foreground)` / `var(--background)`), and `ScheduleManagementDialog` alert switches from `text-red-400` to `border-destructive/30 bg-destructive/10 text-destructive`.
  - Minor 1: `button.tsx` destructive hover uses `hover:brightness-95 dark:hover:brightness-110` (increases contrast on both light and dark, fixing Baby Sleep's `4.12:1` drop) and `ghost` uses `dark:hover:bg-accent/25 dark:hover:text-foreground` (fixing Journal Dark's `2.94:1`).
  - Minor 2: Monaco light selection/findMatch alpha lowered to `0.12` (and `0.08` findMatchHighlight), keeping green strings >= `4.58:1` on both `#f2ede8` canvas and `#ffffff` active line.
  - Minor 3: Bind `--tw-prose-pre-bg` and `--tw-prose-pre-code` on `.markdown-preview` so unlabelled Markdown/Wiki fences adapt to light themes.

## Constraints

- Keep existing `ThemeSource`, `ResolvedTheme`, and `MobileTheme` types unchanged.
- Do not touch `packages/ui/src/components/appearance/` (another session is editing Appearance settings in this shared worktree).
- Do not touch `electron/src/main.ts` (`nativeTheme.themeSource = "dark"` drives the macOS tray icon polarity via `nativeTheme.shouldUseDarkColors`).
- Do not modify the BST or Journal repositories.
- Stage only our own files by explicit path; no `Co-Authored-By` trailers.
